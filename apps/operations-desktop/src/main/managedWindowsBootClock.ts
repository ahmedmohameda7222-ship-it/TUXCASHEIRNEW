import { execFileSync } from 'node:child_process';
import { win32 } from 'node:path';
import {
  managedClockDecision,
  type ManagedClockAnchor,
  type ManagedClockDecision,
  type NativeClockSample,
} from '@tux/application';

// Microsoft documents GetTickCount64 as including suspend/hibernation, with a
// 10–16ms timer resolution. Boot identity comes from the kernel's boot GUID,
// not LastBootUpTime, Date.now, process uptime, machine UUID or renderer input.
// SYSTEM_BOOT_ENVIRONMENT_INFORMATION (class 90) is an internal NT structure:
// unsupported API or layout must fail closed; actual Windows CI is a release gate.
const WINDOWS_PROBE = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Globalization;
using System.Runtime.InteropServices;
public static class TuxBootClock {
  [DllImport("ntdll.dll", ExactSpelling=true)] static extern int NtQuerySystemInformation(int cls, IntPtr data, uint length, out uint returned);
  [DllImport("kernel32.dll", ExactSpelling=true)] static extern ulong GetTickCount64();
  public static string Read() {
    IntPtr p = Marshal.AllocHGlobal(64);
    try {
      uint n;
      if (NtQuerySystemInformation(90,p,64,out n)!=0 || n<16 || n>64) throw new InvalidOperationException();
      byte[] b=new byte[16]; Marshal.Copy(p,b,0,16); Guid id=new Guid(b);
      if(id==Guid.Empty) throw new InvalidOperationException();
      return id.ToString("D")+"|"+GetTickCount64().ToString(CultureInfo.InvariantCulture);
    } finally { Marshal.FreeHGlobal(p); }
  }
}
'@
[TuxBootClock]::Read()
`;
function readNativeWindowsClock(): string {
  if (process.platform !== 'win32') throw Error('Unsupported native platform.');
  // Only the OS-installed Windows PowerShell, never PATH lookup, a command from
  // the renderer, an external download, or a dynamic argument/script.
  const root = process.env['SystemRoot'];
  if (!root || !/^[A-Za-z]:\\[^\r\n]+$/.test(root) || win32.normalize(root) !== root)
    throw Error('Windows system directory unavailable.');
  const system32 = win32.join(root, 'System32');
  return execFileSync(
    win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(WINDOWS_PROBE, 'utf16le').toString('base64'),
    ],
    { cwd: system32, windowsHide: true, timeout: 5000, maxBuffer: 1024, encoding: 'utf8' },
  );
}
export function createWindowsBootClock(
  readNative: () => string = readNativeWindowsClock,
): () => NativeClockSample {
  let previous: NativeClockSample | undefined;
  return () => {
    try {
      const match =
        /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\|(0|[1-9][0-9]{0,15})\r?\n?$/i.exec(
          readNative(),
        );
      if (!match || match[1] === '00000000-0000-0000-0000-000000000000') throw Error();
      const monotonicMs = Number(match[2]);
      const bootIdentity = 'windows-kernel:' + match[1]!.toLowerCase();
      if (
        !Number.isSafeInteger(monotonicMs) ||
        monotonicMs < 0 ||
        (previous && (previous.bootIdentity !== bootIdentity || previous.monotonicMs > monotonicMs))
      )
        throw Error();
      return (previous = { bootIdentity, monotonicMs });
    } catch {
      throw Error('Windows clock authority unavailable. Reconnect to verify the Business Day.');
    }
  };
}
// Conservative +/-32ms bracket covers both captured and current tick rounding.
// An ambiguous cutoff requires an online server reading, never a continuation.
export function windowsClockDecision(
  anchor: ManagedClockAnchor,
  day: string,
  now: NativeClockSample,
): ManagedClockDecision {
  if (now.monotonicMs < 32 || !Number.isSafeInteger(now.monotonicMs + 32))
    return { state: 'TIME_REVALIDATION_REQUIRED' };
  const lower = managedClockDecision(anchor, day, { ...now, monotonicMs: now.monotonicMs - 32 });
  const upper = managedClockDecision(anchor, day, { ...now, monotonicMs: now.monotonicMs + 32 });
  if (
    lower.state === 'TIME_REVALIDATION_REQUIRED' ||
    upper.state === 'TIME_REVALIDATION_REQUIRED' ||
    lower.state !== upper.state
  )
    return { state: 'TIME_REVALIDATION_REQUIRED' };
  return { state: lower.state, earliest: lower.earliest, latest: upper.latest };
}
