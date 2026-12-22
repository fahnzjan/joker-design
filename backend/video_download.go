package main

import (
	"context"
	"errors"
	"net/http"
	"net/netip"
	"net/url"
	"time"
)

// Only the fixed API origin receives authorization. No redirect, even to the
// same host, inherits the request headers or the API client's transport.
const subRouterVideoBase = "https://subrouter.ai/v1"

func stopVideoRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

func videoContentURL(id string) string {
	return subRouterVideoBase + "/videos/" + id + "/content"
}

func (v videoSpec) useContent(id string, out videoReply) bool {
	if out.Status != "completed" {
		return false
	}
	// Some providers put the authenticated API endpoint in the direct URL field.
	// Only recognize the exact endpoint for the task we just polled.
	direct := v.resultURL(out)
	return v.Protocol.Content || direct == "" || direct == videoContentURL(id)
}

func (s *service) videoContent(ctx context.Context, id, key string) (*http.Response, error) {
	if s.cfg.BaseURL != subRouterVideoBase || !upstreamVideoID.MatchString(id) {
		return nil, videoIssue("request")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, videoContentURL(id), nil)
	if err != nil {
		return nil, videoIssue("request")
	}
	req.Header.Set("Authorization", "Bearer "+key)
	client := http.Client{Transport: s.client.Transport, CheckRedirect: stopVideoRedirect}
	return client.Do(req)
}

type videoDownloader struct {
	// Use the authenticated SubRouter content endpoint when configured or when the result URL is absent.
	content        func(context.Context) (*http.Response, error)
	mediaTransport http.RoundTripper
}

func mediaIssue(err error) videoIssue {
	var issue videoIssue
	if errors.As(err, &issue) {
		return issue
	}
	if issueCode(err) == "timeout" {
		return "media_timeout"
	}
	return "media_network"
}

func mediaAddress(source string) (*url.URL, error) {
	u, err := url.Parse(source)
	if err != nil || !validMediaURL(u) {
		return nil, videoIssue("media_url")
	}
	if ip, err := netip.ParseAddr(u.Hostname()); err == nil && !publicMediaAddr(ip) {
		return nil, videoIssue("media_host")
	}
	return u, nil
}

func storeVideoResponse(ctx context.Context, res *http.Response, dir string, clip *videoInfo) error {
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return videoIssue("media_http")
	}
	if res.ContentLength > maxVideoBytes {
		return videoIssue("media_size")
	}
	return storeVideo(ctx, dir, res.Body, clip)
}

func canTryDirect(err error) bool {
	switch err {
	case videoIssue("media_url"), videoIssue("media_host"), videoIssue("media_network"),
		videoIssue("media_timeout"), videoIssue("media_redirect"), videoIssue("media_http"),
		videoIssue("media_empty"), videoIssue("media_read"), videoIssue("media_probe"):
		return true
	default:
		return false
	}
}

func (d videoDownloader) save(ctx context.Context, dir, direct string, clip *videoInfo, meta *videoReceipt) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	if d.mediaTransport == nil {
		d.mediaTransport = publicMediaTransport()
	}
	media := http.Client{Transport: d.mediaTransport, CheckRedirect: stopVideoRedirect}
	seen := make(map[string]bool)
	// This map is local to a single poll. Neither signed URLs nor transport
	// errors are written to the job, an API response, or a log.
	attempt := func(res *http.Response, source string) error {
		for redirects := 0; ; redirects++ {
			if res == nil {
				meta.HTTP = 0
				u, err := mediaAddress(source)
				if err != nil {
					return err
				}
				if seen[source] {
					return videoIssue("media_redirect")
				}
				seen[source] = true
				req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
				if err != nil {
					return videoIssue("media_url")
				}
				res, err = media.Do(req)
				if err != nil {
					return mediaIssue(err)
				}
			}
			meta.HTTP = res.StatusCode
			switch res.StatusCode {
			case 301, 302, 303, 307, 308:
				next, err := res.Location()
				res.Body.Close()
				if redirects >= 3 || err != nil || !validMediaURL(next) {
					return videoIssue("media_redirect")
				}
				source = next.String()
				res = nil
			default:
				return storeVideoResponse(ctx, res, dir, clip)
			}
		}
	}
	pollStatus := meta.HTTP
	meta.HTTP = 0
	var err error
	if d.content != nil {
		var res *http.Response
		res, err = d.content(ctx)
		if err == nil {
			meta.ContentHTTP = res.StatusCode
			if res.Request != nil {
				seen[res.Request.URL.String()] = true
			}
			err = attempt(res, "")
		} else {
			err = mediaIssue(err)
		}
	}
	// A separate direct URL can recover a failed content route. Never repeat
	// the same URL or retry a local write, size, or editing-limit failure.
	if d.content == nil || (canTryDirect(err) && direct != "" && !seen[direct] && ctx.Err() == nil) {
		err = attempt(nil, direct)
	}
	if err != nil {
		meta.PollHTTP = pollStatus
		if ctx.Err() == context.DeadlineExceeded {
			return videoIssue("media_timeout")
		}
	} else {
		meta.HTTP = pollStatus
	}
	return err
}
