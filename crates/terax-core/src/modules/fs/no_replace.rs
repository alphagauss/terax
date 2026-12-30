//! 各桌面平台的原子无覆盖重命名，用于发布新文件和目录。

use std::path::Path;

/// 使用 `symlink_metadata` 检查目标是否存在，避免跟随并忽略悬空符号链接。
pub(crate) fn metadata_if_exists(path: &Path) -> std::io::Result<Option<std::fs::Metadata>> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => Ok(Some(meta)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// 将来源移动到空闲目标，目标已存在时保留双方。
#[cfg(windows)]
pub fn rename_no_replace(source: &Path, target: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};

    let source: Vec<u16> = source
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let target: Vec<u16> = target
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let result = unsafe { MoveFileExW(source.as_ptr(), target.as_ptr(), MOVEFILE_WRITE_THROUGH) };
    if result == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
pub fn rename_no_replace(source: &Path, target: &Path) -> std::io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let source = CString::new(source.as_os_str().as_bytes())?;
    let target = CString::new(target.as_os_str().as_bytes())?;
    let result = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            source.as_ptr(),
            libc::AT_FDCWD,
            target.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(target_vendor = "apple")]
pub fn rename_no_replace(source: &Path, target: &Path) -> std::io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let source = CString::new(source.as_os_str().as_bytes())?;
    let target = CString::new(target.as_os_str().as_bytes())?;
    let result = unsafe { libc::renamex_np(source.as_ptr(), target.as_ptr(), libc::RENAME_EXCL) };
    if result == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(all(
    unix,
    not(any(target_os = "linux", target_os = "android", target_vendor = "apple"))
))]
pub fn rename_no_replace(_source: &Path, _target: &Path) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "atomic no-replace rename is not supported on this platform",
    ))
}

#[test]
fn concurrent_publish_keeps_the_losing_source() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("published");
    let barrier = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        for name in ["first", "second"] {
            let source = dir.path().join(name);
            std::fs::write(&source, name).unwrap();
            let (target, barrier) = (&target, &barrier);
            scope.spawn(move || {
                barrier.wait();
                if rename_no_replace(&source, target).is_ok() {
                    assert_eq!(std::fs::read_to_string(target).unwrap(), name);
                } else {
                    assert_eq!(std::fs::read_to_string(source).unwrap(), name);
                }
            });
        }
    });
    assert!(target.exists());
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
}
