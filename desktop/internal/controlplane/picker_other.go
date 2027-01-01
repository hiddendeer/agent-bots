//go:build !windows

package controlplane

import "errors"

func openFolder(string) error { return errors.New("请复制项目路径") }

func pickFolder() (string, error) { return "", errors.New("请手动输入本机目录") }
