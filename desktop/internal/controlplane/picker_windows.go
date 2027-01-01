package controlplane

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// IFileOpenDialog inherits IModalWindow and IFileDialog. Keep the COM
// apartment and all interface calls, including Release, on one OS thread.
type shellObject struct{ vtable *[27]uintptr }

func (o *shellObject) release() { syscall.SyscallN(o.vtable[2], uintptr(unsafe.Pointer(o))) }

func openFolder(dir string) error {
	path, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, windows.StringToUTF16Ptr("explore"), path, nil, nil, windows.SW_SHOWNORMAL)
}

func pickFolder() (string, error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err != nil && err != syscall.Errno(1) {
		return "", err
	}
	defer windows.CoUninitialize()

	clsid, _ := windows.GUIDFromString("{DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7}")
	iid, _ := windows.GUIDFromString("{D57C7288-D4AD-4768-BE02-9D969532D960}")
	var dlg *shellObject
	create := windows.NewLazySystemDLL("ole32.dll").NewProc("CoCreateInstance")
	hr, _, _ := create.Call(uintptr(unsafe.Pointer(&clsid)), 0, 1, uintptr(unsafe.Pointer(&iid)), uintptr(unsafe.Pointer(&dlg)))
	failure := func(hr uintptr) error { return fmt.Errorf("系统目录选择失败 (0x%08X)", uint32(hr)) }
	if int32(hr) < 0 {
		return "", failure(hr)
	}
	defer dlg.release()
	var flags uint32
	hr, _, _ = syscall.SyscallN(dlg.vtable[10], uintptr(unsafe.Pointer(dlg)), uintptr(unsafe.Pointer(&flags)))
	if int32(hr) < 0 {
		return "", failure(hr)
	}
	const pickFolders = 0x20 | 0x40 | 0x800 // FOS_PICKFOLDERS | FORCEFILESYSTEM | PATHMUSTEXIST
	hr, _, _ = syscall.SyscallN(dlg.vtable[9], uintptr(unsafe.Pointer(dlg)), uintptr(flags|pickFolders))
	if int32(hr) < 0 {
		return "", failure(hr)
	}
	hr, _, _ = syscall.SyscallN(dlg.vtable[3], uintptr(unsafe.Pointer(dlg)), 0)
	if uint32(hr) == 0x800704C7 {
		return "", nil
	}
	if int32(hr) < 0 {
		return "", failure(hr)
	}
	var item *shellObject
	hr, _, _ = syscall.SyscallN(dlg.vtable[20], uintptr(unsafe.Pointer(dlg)), uintptr(unsafe.Pointer(&item)))
	if int32(hr) < 0 {
		return "", failure(hr)
	}
	defer item.release()
	var name *uint16
	// IShellItem::GetDisplayName(SIGDN_FILESYSPATH)
	hr, _, _ = syscall.SyscallN(item.vtable[5], uintptr(unsafe.Pointer(item)), 0x80058000, uintptr(unsafe.Pointer(&name)))
	if int32(hr) < 0 {
		return "", failure(hr)
	}
	defer windows.CoTaskMemFree(unsafe.Pointer(name))
	dir := windows.UTF16PtrToString(name)
	if !filepath.IsAbs(dir) || len(filepath.VolumeName(dir)) != 2 {
		return "", errors.New("请选择本机目录")
	}
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		return "", errors.New("目录不存在或无权访问")
	}
	return filepath.Clean(dir), nil
}
