using System;
using System.Runtime.InteropServices;
using System.Text;

public static class DshRestart
{
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct Identity { public int Pid; public long Start; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Application
    {
        public Identity Process;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string Service;
        public int Type, Status, Session, Restartable;
    }

    const string Library = "rstrtmgr.dll";
    const int RmMainWindow = 1;

    [DllImport(Library, CharSet = CharSet.Unicode)]
    static extern int RmStartSession(out uint handle, uint flags, StringBuilder key);
    [DllImport(Library)]
    static extern int RmRegisterResources(uint handle, uint files, IntPtr paths, uint count,
        ref Identity process, uint services, IntPtr names);
    [DllImport(Library)]
    static extern int RmGetList(uint handle, out uint needed, ref uint count, out Application app, out uint reboot);
    [DllImport(Library)]
    static extern int RmEndSession(uint handle);
    [DllImport(Library)]
    static extern int RmShutdown(uint handle, uint flags, IntPtr callback);

    // Closing the window only hides DSH in the tray. Register exactly one
    // process (PID + FILETIME), never a file shared by multiple applications.
    public static bool RequestExit(int pid, long start, int session)
    {
        uint handle, needed, count = 1, reboot;
        Application app;
        var target = new Identity { Pid = pid, Start = start };
        if (RmStartSession(out handle, 0, new StringBuilder(33)) != 0) return false;
        try
        {
            if (RmRegisterResources(handle, 0, IntPtr.Zero, 1, ref target, 0, IntPtr.Zero) != 0 ||
                RmGetList(handle, out needed, ref count, out app, out reboot) != 0 ||
                reboot != 0 || needed != 1 || count != 1 || app.Type != RmMainWindow ||
                app.Session != session || app.Process.Pid != pid || app.Process.Start != start)
                return false;

            // No force flag. A refusal or timeout stops the cycle.
            return RmShutdown(handle, 0, IntPtr.Zero) == 0;
        }
        finally { RmEndSession(handle); }
    }
}
