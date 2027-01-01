# Starts a program on a desktop of its own, so that its window neither shows nor takes the keyboard from whoever sits here.
# Writes the process id, the milliseconds until its window showed (0: never), and at the end its exit code. The line "close" does what the cross in the window's corner does, "end" asks what Windows asks when it shuts down, and "yes" answers Minna's own question.
param([string]$exe, [string]$arguments = "")
Add-Type -TypeDefinition @'
using System; using System.ComponentModel; using System.Runtime.InteropServices;
public static class Aside {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Startup {
    public int size; public string reserved, desktop, title; public int x, y, w, h, cw, ch, fill, flags; public short show, more; public IntPtr data, input, output, error; }
  [StructLayout(LayoutKind.Sequential)] struct Made { public IntPtr process, thread; public int pid, tid; }
  [DllImport("user32")] static extern bool SetThreadDesktop(IntPtr desktop);
  delegate bool Each(IntPtr window, IntPtr arg);
  [DllImport("user32", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
  [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcess(string exe, string line, IntPtr a, IntPtr b, bool inherit, int flags, IntPtr env, string dir, ref Startup how, out Made made);
  [DllImport("user32")] static extern bool EnumDesktopWindows(IntPtr desktop, Each each, IntPtr arg);
  [DllImport("user32")] static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32")] static extern int GetWindowTextLength(IntPtr window);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, System.Text.StringBuilder name, int size);
  [DllImport("user32")] static extern bool PostMessage(IntPtr window, int message, IntPtr a, IntPtr b);
  [DllImport("kernel32")] static extern int WaitForSingleObject(IntPtr handle, int ms);
  [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr process, out int code);
  public static void Run(string exe, string arguments) {
    var name = "minna-tests"; // always the same one, since a web view cannot be shared between desktops
    var desktop = CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
    if (desktop == IntPtr.Zero) throw new Win32Exception();
    var how = new Startup { desktop = name }; how.size = Marshal.SizeOf(how);
    Made made;
    var time = System.Diagnostics.Stopwatch.StartNew();
    if (!CreateProcess(exe, "\"" + exe + "\" " + arguments, IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, null, ref how, out made)) throw new Win32Exception();
    Console.WriteLine(made.pid);
    var asked = new System.Threading.Thread(() => {
      SetThreadDesktop(desktop); // messages do not reach from one desktop to another
      for (var line = Console.ReadLine(); line != null; line = Console.ReadLine())
        EnumDesktopWindows(desktop, (w, _) => {
          int pid; GetWindowThreadProcessId(w, out pid);
          if (pid != made.pid || GetWindowTextLength(w) == 0) return true;
          var kind = new System.Text.StringBuilder(99); GetClassName(w, kind, 99);
          if (line == "close") PostMessage(w, 0x10, IntPtr.Zero, IntPtr.Zero);
          else if (line == "end") PostMessage(w, 0x11, IntPtr.Zero, IntPtr.Zero); // WM_QUERYENDSESSION
          else if (kind.ToString() == "#32770") PostMessage(w, 0x466, (IntPtr)1001, IntPtr.Zero); // TDM_CLICK_BUTTON, the second one
          return true;
        }, IntPtr.Zero);
    }) { IsBackground = true };
    asked.Start();
    var shown = false;
    while (!shown && WaitForSingleObject(made.process, 10) != 0)
      EnumDesktopWindows(desktop, (w, _) => { int pid; GetWindowThreadProcessId(w, out pid); shown |= pid == made.pid && IsWindowVisible(w) && GetWindowTextLength(w) > 0; return true; }, IntPtr.Zero);
    Console.WriteLine(shown ? time.ElapsedMilliseconds : 0);
    WaitForSingleObject(made.process, -1);
    int code; GetExitCodeProcess(made.process, out code);
    Console.WriteLine(code);
  }
}
'@
[Aside]::Run($exe, $arguments)
