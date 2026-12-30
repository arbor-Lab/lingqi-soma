#!/usr/bin/env python3
"""Windows Job Object that kills every managed child when the panel process exits.

The control panel creates one job with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE and
assigns every process it starts (and every pre-existing managed process it
adopts) to that job.  The job handle stays open for the lifetime of the panel.
If the panel exits normally, is closed, crashes, or is killed, Windows closes the
handle and terminates all remaining members.  This is what ties Breeze, the
speaker bridge, the pet host, SnowLuma, the Stardew bridge, SMAPI and the game to
the control panel's lifetime.
"""

from __future__ import annotations

import ctypes
import ctypes.wintypes as wintypes
import os
import threading

try:  # safe import for tests on non-Windows (the panel itself is Windows-only)
    import psutil
except Exception:  # pragma: no cover
    psutil = None

JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000
JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
JOB_OBJECT_BASIC_PROCESS_ID_LIST = 3
PROCESS_SET_QUOTA = 0x0100
PROCESS_TERMINATE = 0x0001
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000


class _IO_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("ReadOperationCount", ctypes.c_ulonglong),
        ("WriteOperationCount", ctypes.c_ulonglong),
        ("OtherOperationCount", ctypes.c_ulonglong),
        ("ReadTransferCount", ctypes.c_ulonglong),
        ("WriteTransferCount", ctypes.c_ulonglong),
        ("OtherTransferCount", ctypes.c_ulonglong),
    ]


class _JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", wintypes.LARGE_INTEGER),
        ("PerJobUserTimeLimit", wintypes.LARGE_INTEGER),
        ("LimitFlags", wintypes.DWORD),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", wintypes.DWORD),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", wintypes.DWORD),
        ("SchedulingClass", wintypes.DWORD),
    ]


class _JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", _JOBOBJECT_BASIC_LIMIT_INFORMATION),
        ("IoInfo", _IO_COUNTERS),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


class _JOBOBJECT_BASIC_PROCESS_ID_LIST(ctypes.Structure):
    _fields_ = [
        ("NumberOfAssignedProcesses", wintypes.DWORD),
        ("NumberOfProcessIdsInList", wintypes.DWORD),
        ("ProcessIdList", ctypes.c_size_t * 1024),
    ]


class WinJob:
    def __init__(self, log=None):
        self._log = log or (lambda _message: None)
        self._handle = None
        self._lock = threading.Lock()
        self.last_error: str | None = None
        if os.name != "nt":
            self.last_error = "not windows"
            return
        try:
            self._kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            self._kernel32.CreateJobObjectW.restype = wintypes.HANDLE
            self._kernel32.CreateJobObjectW.argtypes = [wintypes.LPVOID, wintypes.LPCWSTR]
            self._kernel32.SetInformationJobObject.argtypes = [
                wintypes.HANDLE,
                ctypes.c_int,
                wintypes.LPVOID,
                wintypes.DWORD,
            ]
            self._kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
            self._kernel32.OpenProcess.restype = wintypes.HANDLE
            self._kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            self._kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
            self._kernel32.QueryInformationJobObject.argtypes = [
                wintypes.HANDLE,
                ctypes.c_int,
                wintypes.LPVOID,
                wintypes.DWORD,
                wintypes.LPVOID,
            ]
            self._kernel32.IsProcessInJob.argtypes = [
                wintypes.HANDLE,
                wintypes.HANDLE,
                ctypes.POINTER(wintypes.BOOL),
            ]
            handle = self._kernel32.CreateJobObjectW(None, None)
            if not handle:
                self.last_error = f"CreateJobObject failed: {ctypes.get_last_error()}"
                return
            info = _JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            ok = self._kernel32.SetInformationJobObject(
                handle,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                ctypes.byref(info),
                ctypes.sizeof(info),
            )
            if not ok:
                self.last_error = f"SetInformationJobObject failed: {ctypes.get_last_error()}"
                self._kernel32.CloseHandle(handle)
                return
            self._handle = handle
            self._log("面板托管 Job Object 已创建（退出面板会结束成员进程）")
        except Exception as exc:  # noqa: BLE001
            self.last_error = str(exc)

    @property
    def enabled(self) -> bool:
        return bool(self._handle)

    @property
    def handle(self):
        return self._handle

    def _windows_error(self) -> str:
        try:
            return ctypes.WinError(ctypes.get_last_error()).strerror
        except Exception:
            return str(ctypes.get_last_error())

    def assign(self, pid: int) -> bool:
        if not self._handle or not pid:
            return False
        with self._lock:
            handle = self._kernel32.OpenProcess(
                PROCESS_SET_QUOTA | PROCESS_TERMINATE, False, int(pid)
            )
            if not handle:
                self.last_error = f"OpenProcess({pid}): {self._windows_error()}"
                return False
            try:
                ok = bool(self._kernel32.AssignProcessToJobObject(self._handle, handle))
                if not ok:
                    self.last_error = f"AssignProcessToJobObject({pid}): {self._windows_error()}"
                return ok
            finally:
                self._kernel32.CloseHandle(handle)

    def assign_tree(self, pid: int) -> list[int]:
        assigned: list[int] = []
        pids = [int(pid)]
        if psutil is not None:
            try:
                proc = psutil.Process(int(pid))
                pids.extend(child.pid for child in proc.children(recursive=True))
            except Exception:
                pass
        else:
            self._log("psutil 不可用：只能逐个 assign，子进程交给 adopt_missing 补")
        for item in pids:
            if item and item not in assigned and self.assign(item):
                assigned.append(item)
        return assigned

    def is_member(self, pid: int) -> bool:
        if not self._handle or not pid:
            return False
        with self._lock:
            handle = self._kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
            if not handle:
                return False
            try:
                result = wintypes.BOOL()
                ok = self._kernel32.IsProcessInJob(handle, self._handle, ctypes.byref(result))
                return bool(ok and result.value)
            finally:
                self._kernel32.CloseHandle(handle)

    def pids(self) -> list[int]:
        if not self._handle:
            return []
        data = _JOBOBJECT_BASIC_PROCESS_ID_LIST()
        with self._lock:
            ok = self._kernel32.QueryInformationJobObject(
                self._handle,
                JOB_OBJECT_BASIC_PROCESS_ID_LIST,
                ctypes.byref(data),
                ctypes.sizeof(data),
                None,
            )
        if not ok:
            return []
        count = min(int(data.NumberOfProcessIdsInList), 1024)
        return [int(data.ProcessIdList[index]) for index in range(count)]

    def close(self) -> None:
        with self._lock:
            if not self._handle:
                return
            try:
                self._kernel32.CloseHandle(self._handle)
                self._log("面板托管 Job Object 已关闭，剩余成员进程会一并结束")
            finally:
                self._handle = None
