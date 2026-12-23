package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"strings"
	"time"

	"github.com/qiniu/go-sdk/v7/client"
	"github.com/qiniu/go-sdk/v7/storagev2/apis"
	"github.com/qiniu/go-sdk/v7/storagev2/credentials"
	"github.com/qiniu/go-sdk/v7/storagev2/downloader"
	httpclient "github.com/qiniu/go-sdk/v7/storagev2/http_client"
	"github.com/qiniu/go-sdk/v7/storagev2/uploader"
	"github.com/qiniu/go-sdk/v7/storagev2/uplog"
	"github.com/qiniu/go-sdk/v7/storagev2/uptoken"
)

type qiniuConfig struct {
	Bucket    string `json:"bucket"`
	AccessKey string `json:"access_key"`
	SecretKey string `json:"secret_key"`
}

type kodo struct {
	bucket string
	creds  *credentials.Credentials
	api    *apis.Storage
	up     *uploader.UploadManager
}

func newKodo(c qiniuConfig) (*kodo, error) {
	for name, field := range map[string]*string{
		"MIRA_QINIU_BUCKET":     &c.Bucket,
		"MIRA_QINIU_ACCESS_KEY": &c.AccessKey,
		"MIRA_QINIU_SECRET_KEY": &c.SecretKey,
	} {
		if v, ok := os.LookupEnv(name); ok {
			*field = v
		}
		*field = strings.TrimSpace(*field)
	}
	if c == (qiniuConfig{}) {
		return nil, nil
	}
	if c.Bucket == "" || c.AccessKey == "" || c.SecretKey == "" || strings.ContainsAny(c.Bucket, ":/\\") {
		return nil, errors.New("请检查七牛云 bucket、access_key 和 secret_key 配置")
	}
	uplog.DisableUplog()
	creds := credentials.NewCredentials(c.AccessKey, c.SecretKey)
	opts := httpclient.Options{Credentials: creds}
	return &kodo{
		bucket: c.Bucket, creds: creds, api: apis.NewStorage(&opts),
		up: newMediaUploader(opts),
	}, nil
}

func newMediaUploader(opts httpclient.Options) *uploader.UploadManager {
	return uploader.NewUploadManager(&uploader.UploadManagerOptions{
		Options: opts, MultiPartsUploaderVersion: uploader.MultiPartsUploaderVersionV1, PartSize: qiniuBlock,
	})
}

// Do not put SDK errors, credentials or signed URLs into logs.
func kodoError(action string, err error) error {
	var info *client.ErrorInfo
	if errors.As(err, &info) {
		return fmt.Errorf("七牛%s失败 (HTTP %d)", action, info.Code)
	}
	return fmt.Errorf("七牛%s失败，请检查网络和空间配置", action)
}

func (k *kodo) checkPrivate(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	info, err := k.api.GetBucketInfo(ctx, &apis.GetBucketInfoRequest{Bucket: k.bucket}, nil)
	if err != nil {
		return kodoError("查询空间权限", err)
	}
	if info.Private != 1 {
		return errors.New("为保护用户素材，仅允许同步到七牛私有空间")
	}
	return nil
}

func (k *kodo) stat(ctx context.Context, key string) (mediaInfo, error) {
	res, err := k.api.StatObject(ctx, &apis.StatObjectRequest{Entry: k.bucket + ":" + key}, nil)
	if err != nil {
		var info *client.ErrorInfo
		if errors.As(err, &info) && info.Code == 612 {
			return mediaInfo{}, os.ErrNotExist
		}
		return mediaInfo{}, kodoError("查询文件", err)
	}
	return mediaInfo{res.Size, res.Hash}, nil
}

func (k *kodo) put(ctx context.Context, key, kind string, src io.Reader) error {
	policy, err := uptoken.NewPutPolicyWithKey(k.bucket, key, time.Now().Add(time.Hour))
	if err != nil {
		return errors.New("七牛上传策略无效")
	}
	options := uploader.ObjectOptions{BucketName: k.bucket, ObjectName: &key, FileName: path.Base(key), ContentType: kind,
		UpToken: uptoken.NewSigner(policy.SetInsertOnly(1), k.creds)}
	if err = k.up.UploadReader(ctx, src, &options, nil); err != nil {
		var info *client.ErrorInfo
		// Another process might have uploaded first. The caller always verifies the object.
		if !errors.As(err, &info) || info.Code != 614 {
			return kodoError("上传", err)
		}
	}
	return nil
}

func (k *kodo) get(ctx context.Context, key string, dst io.Writer) error {
	var opts downloader.ObjectOptions
	opts.BucketName = k.bucket
	down := downloader.NewDownloadManager(&downloader.DownloadManagerOptions{Options: httpclient.Options{Credentials: k.creds}})
	// Hide io.Closer: the SDK closes its destination before we verify the bytes.
	if _, err := down.DownloadToWriter(ctx, key, struct{ io.Writer }{dst}, &opts); err != nil {
		return kodoError("下载", err)
	}
	return nil
}
