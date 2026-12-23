package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// Only locally defined codes and structural metadata may cross the canvas API boundary.
// Never forward response text, network errors, task IDs or media URLs.
type videoReceipt struct {
	PollHTTP    int    `json:"poll_http,omitempty"`
	ContentHTTP int    `json:"content_http,omitempty"`
	Stage       string `json:"stage"`
	Code        string `json:"code"`
	HTTP        int    `json:"http,omitempty"`
	ElapsedMS   int64  `json:"elapsed_ms"`
	HasError    bool   `json:"has_error,omitempty"`
	HasID       bool   `json:"has_id"`
	HasTaskID   bool   `json:"has_task_id"`
	Parameter   string `json:"parameter,omitempty"`
	Message     string `json:"message,omitempty"`
}

var receiptReasons = map[string]string{
	"binding":        "本地通道读取失败或已停用，未向商家发出请求",
	"request":        "本地请求构造失败，未向商家发出请求",
	"timeout":        "等待商家响应超时",
	"network":        "连接商家接口失败",
	"redirect":       "商家接口返回重定向，已停止跟随",
	"auth":           "请核对商家授权与模型访问权限",
	"billing":        "请核对商家账户余额与计费状态",
	"parameters":     "请核对商家模型与请求参数",
	"endpoint":       "请核对商家接口路径或任务是否存在",
	"rate":           "请核对商家限流与配额",
	"server":         "商家网关或服务异常",
	"http":           "商家接口返回非成功状态",
	"read":           "商家响应读取中断",
	"large":          "商家响应超出读取上限",
	"json":           "商家未返回有效的 JSON 对象",
	"error_field":    "商家回执含错误字段，未取得可用任务编号",
	"missing_id":     "商家回执缺少本协议要求的任务编号",
	"invalid_id":     "商家回执中的任务编号格式异常",
	"failed":         "商家返回任务失败",
	"status":         "商家返回的任务状态无法识别",
	"media_url":      "未取得有效的成片下载地址",
	"media_host":     "无法连接成片服务器的公网地址",
	"media_network":  "连接成片下载服务失败",
	"media_timeout":  "成片下载超时",
	"media_redirect": "成片下载跳转无效或次数过多",
	"media_http":     "成片下载服务未返回文件",
	"media_empty":    "下载的成片为空",
	"media_read":     "成片传输中断",
	"media_size":     "成片超过 128 MiB 下载上限",
	"media_save":     "成片无法写入本地目录",
	"media_probe":    "下载的文件无法解析为 MP4，请检查文件格式及 ffprobe",
	"media_limits":   "成片时长、帧数或画面尺寸超出本地编辑限制",
}

func (d *videoReceipt) finish(stage, code string, start time.Time) {
	d.Stage, d.Code, d.ElapsedMS = stage, code, time.Since(start).Milliseconds()
	d.Message = receiptReasons[code]
	if code == "parameters" && d.Parameter != "" {
		d.Message = "请核对视频请求参数 " + d.Parameter
	}
	if stage == "download" && d.Message != "" {
		if d.HTTP >= 300 {
			d.Message = fmt.Sprintf("HTTP %d · %s", d.HTTP, d.Message)
		}
		d.Message = "商家已完成。" + d.Message
	} else if d.Message != "" && d.HTTP != 0 {
		d.Message = fmt.Sprintf("HTTP %d · %s", d.HTTP, d.Message)
	}
}

type videoIssue string

func (e videoIssue) Error() string { return string(e) }
func issueCode(err error) string {
	if e, ok := err.(videoIssue); ok {
		return string(e)
	}
	var n net.Error
	if errors.Is(err, context.DeadlineExceeded) || errors.As(err, &n) && n.Timeout() {
		return "timeout"
	}
	return "network"
}

func httpIssue(status int) videoIssue {
	switch status {
	case 400, 422:
		return "parameters"
	case 401, 403:
		return "auth"
	case 402:
		return "billing"
	case 404:
		return "endpoint"
	case 408, 504:
		return "timeout"
	case 429:
		return "rate"
	}
	if status >= 500 {
		return "server"
	}
	if status >= 300 && status < 400 {
		return "redirect"
	}
	return "http"
}

var videoTypeError = regexp.MustCompile(`(?i)cannot unmarshal \w+ into Go struct field (?:[\w.]+\.)?(\w+) of type \w+`)
var videoFieldError = regexp.MustCompile(`(?i)(?:invalid (?:field|parameter)(?: name)?[: ]+|(?:field|parameter) +)["']?([a-z_]+)\b|\b([a-z_]+)["']? (?:must be|is required|should be|is invalid)\b`)

// Never persist arbitrary upstream text, even in a structured param field.
func videoErrorParameter(body io.Reader) string {
	const limit = 16 << 10
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil || len(data) > limit {
		return ""
	}
	type detail struct {
		Param   string `json:"param"`
		Message string `json:"message"`
	}
	var reply struct {
		detail
		Error json.RawMessage `json:"error"`
	}
	if json.Unmarshal(data, &reply) != nil {
		return ""
	}
	var nested detail
	if len(reply.Error) > 0 && json.Unmarshal(reply.Error, &nested) != nil {
		// Some gateways return error as a string instead of an object.
		_ = json.Unmarshal(reply.Error, &nested.Message)
	}
	for _, d := range []detail{nested, reply.detail} {
		name := d.Param
		if name == "" {
			if match := videoTypeError.FindStringSubmatch(d.Message); match != nil {
				name = match[1]
			} else if match := videoFieldError.FindStringSubmatch(d.Message); match != nil {
				name = match[1] + match[2]
			}
		}
		name = strings.ToLower(name)
		switch name {
		case "model", "prompt", "resolution", "seconds", "duration", "size", "ratio", "aspect_ratio", "generate_audio", "audio", "reference_videos", "reference_video", "input_reference":
			return name
		}
	}
	return ""
}

func (out *videoReply) decode(res *http.Response) error {
	return out.decodeWithKey(res, "")
}

func (out *videoReply) decodeWithKey(res *http.Response, key string) error {
	out.meta.HTTP = res.StatusCode
	const limit = 1 << 20
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err == nil && len(data) <= limit {
		out.response = parameterText(data, key)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		issue := httpIssue(res.StatusCode)
		if issue == "parameters" {
			out.meta.Parameter = videoErrorParameter(bytes.NewReader(data))
		}
		return issue
	}
	if err != nil {
		if issueCode(err) == "timeout" {
			return videoIssue("timeout")
		}
		return videoIssue("read")
	}
	if len(data) > limit {
		return videoIssue("large")
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(data, &fields) != nil || fields == nil {
		return videoIssue("json")
	}
	// Decode independently so that an unrelated optional field cannot mask a valid receipt.
	if field, ok := fields["error"]; ok && string(field) != "null" && string(field) != `""` && string(field) != "false" {
		out.meta.HasError = true
	}
	_, out.meta.HasID = fields["id"]
	_, out.meta.HasTaskID = fields["task_id"]
	_ = json.Unmarshal(fields["id"], &out.ID)
	_ = json.Unmarshal(fields["task_id"], &out.TaskID)
	out.Progress = taskProgress(fields["progress"])
	_ = json.Unmarshal(fields["status"], &out.Status)
	_ = json.Unmarshal(fields["video_url"], &out.VideoURL)
	if json.Unmarshal(fields["task_result"], &out.Result) != nil {
		out.Result.Videos = nil
	}
	return nil
}

func (rec *videoRecord) submitted(spec videoSpec, out videoReply, err error, start time.Time) {
	rec.Info.Status = "unknown"
	code := "accepted"
	if err != nil {
		code = issueCode(err)
		if code == "binding" || code == "request" {
			rec.Info.Status = "failed"
		}
	} else {
		rec.UpstreamID = spec.jobID(out)
		rec.Info.Progress = out.Progress
		switch {
		case out.Status == "failed":
			rec.Info.Status, code = "failed", "failed"
		case rec.UpstreamID != "":
			rec.Info.Status = "queued"
		case out.meta.HasError:
			code = "error_field"
		case out.meta.HasID || spec.Protocol.TaskID && out.meta.HasTaskID:
			code = "invalid_id"
		default:
			code = "missing_id"
		}
	}
	out.meta.finish("submit", code, start)
	rec.Info.Receipt = &out.meta
}
