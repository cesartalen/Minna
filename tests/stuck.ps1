# Holds a file so that whoever opens it neither gets it nor an error, for as long as this runs. Writes "held", and ends with a line on its input.
param([string]$path)
Add-Type -TypeDefinition @'
using System; using System.ComponentModel; using System.IO; using System.Runtime.InteropServices; using Microsoft.Win32.SafeHandles;
public static class Stuck {
  [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)] static extern SafeFileHandle CreateFile(string path, uint access, int share, IntPtr security, int how, int flags, IntPtr like);
  [DllImport("kernel32", SetLastError = true)] static extern bool DeviceIoControl(SafeFileHandle file, int code, IntPtr a, int b, IntPtr c, int d, IntPtr e, IntPtr overlapped);
  public static void Hold(string path) {
    var file = CreateFile(path, 0x80000000, 7, IntPtr.Zero, 3, 0x40000000, IntPtr.Zero);
    if (file.IsInvalid) throw new Win32Exception();
    var overlapped = Marshal.AllocHGlobal(32);
    for (var i = 0; i < 32; i++) Marshal.WriteByte(overlapped, i, 0);
    // Windows asks us before others open it (a batch oplock), and we never answer.
    if (DeviceIoControl(file, 0x90008, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, overlapped) || Marshal.GetLastWin32Error() != 997) throw new Win32Exception();
    Console.WriteLine("held");
    Console.ReadLine();
    file.Dispose();
  }
}
'@
[Stuck]::Hold($path)
