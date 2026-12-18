using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using ApiInformation = Windows.Foundation.Metadata.ApiInformation;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using System.Runtime.InteropServices.WindowsRuntime;
using WinRT;

internal static class Program
{
    [DllImport("d3d11.dll")]
    private static extern int D3D11CreateDevice(IntPtr adapter, uint driver, IntPtr software,
        uint flags, IntPtr levels, uint count, uint sdk, out IntPtr device, IntPtr level, IntPtr context);
    [DllImport("d3d11.dll")]
    private static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgi, out IntPtr device);

    private static IDirect3DDevice CreateDevice()
    {
        // Create the BGRA device required by the WinRT frame pool.
        Marshal.ThrowExceptionForHR(D3D11CreateDevice(0, 1, 0, 0x20, 0, 0, 7, out var device, 0, 0));
        IntPtr dxgi = 0, winrt = 0;
        try {
            Guid iid = new("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
            Marshal.ThrowExceptionForHR(Marshal.QueryInterface(device, ref iid, out dxgi));
            Marshal.ThrowExceptionForHR(CreateDirect3D11DeviceFromDXGIDevice(dxgi, out winrt));
            return MarshalInterface<IDirect3DDevice>.FromAbi(winrt);
        } finally {
            if (winrt != 0) Marshal.Release(winrt);
            if (dxgi != 0) Marshal.Release(dxgi);
            Marshal.Release(device);
        }
    }

    private static async Task<Bitmap> Capture(GraphicsCaptureItem item)
    {
        using var device = CreateDevice();
        using var pool = Direct3D11CaptureFramePool.CreateFreeThreaded(device,
            DirectXPixelFormat.B8G8R8A8UIntNormalized, 2, item.Size);
        using var session = pool.CreateCaptureSession(item);
        // 1909 lacks this optional property. Leave the system capture border intact.
        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041) &&
            ApiInformation.IsWriteablePropertyPresent("Windows.Graphics.Capture.GraphicsCaptureSession",
                                                      "IsCursorCaptureEnabled"))
            session.IsCursorCaptureEnabled = false;

        // Copy after the callback returns so the frame pool can continue.
        var ready = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        pool.FrameArrived += (_, _) => ready.TrySetResult(true);
        session.StartCapture();
        await ready.Task.WaitAsync(TimeSpan.FromSeconds(8));
        using var frame = pool.TryGetNextFrame() ?? throw new InvalidOperationException("No frame.");
        using var image = await SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface);
        int w = image.PixelWidth, h = image.PixelHeight;
        if (w != frame.ContentSize.Width || h != frame.ContentSize.Height)
            throw new InvalidOperationException("Window resized. Observe again.");
        var data = new byte[checked(w*h*4)];
        image.CopyToBuffer(data.AsBuffer());
        var result = new Bitmap(w,h,PixelFormat.Format32bppRgb);
        var locked = result.LockBits(new Rectangle(0,0,w,h),ImageLockMode.WriteOnly,result.PixelFormat);
        try { Marshal.Copy(data,0,locked.Scan0,data.Length); }
        finally { result.UnlockBits(locked); }
        return result;
    }

    [ComImport, Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IGraphicsCaptureItemInterop {
        IntPtr CreateForWindow(IntPtr hwnd, ref Guid iid);
    }

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);

    private static uint Verify(IntPtr hwnd, string app)
    {
        if (GetWindowThreadProcessId(hwnd, out uint pid) == 0 || !IsWindowVisible(hwnd) || IsIconic(hwnd))
            throw new InvalidOperationException("Window changed, hidden or minimized");
        if (GetWindowDisplayAffinity(hwnd, out uint affinity) && affinity != 0)
            throw new InvalidOperationException("Protected window");
        using var proc = System.Diagnostics.Process.GetProcessById((int)pid);
        if (!string.Equals(proc.MainModule?.FileName, app, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Window owner changed");
        return pid;
    }

    // Use only the HWND selected and approved through Sky. No desktop capture or disk files.
    private static async Task<int> Main(string[] args)
    {
        try {
            if (args.Length != 2 || !long.TryParse(args[0], out long id) || id <= 0 ||
                !GraphicsCaptureSession.IsSupported()) return 2;
            IntPtr hwnd = new(id);
            var pid = Verify(hwnd, args[1]);
            var factory = GraphicsCaptureItem.As<IGraphicsCaptureItemInterop>();
            Guid iid = new("79c3f95b-31f7-4ec2-a464-632ef5d30760");
            var ptr = factory.CreateForWindow(hwnd, ref iid);
            GraphicsCaptureItem item;
            try { item = GraphicsCaptureItem.FromAbi(ptr); }
            finally { Marshal.Release(ptr); }
            using var bitmap = await Capture(item);
            if (Verify(hwnd, args[1]) != pid) return 3;
            // A cursor over an otherwise black surface is not a usable observation.
            int illuminated = 0;
            for (int y = 1; y < bitmap.Height; y += 8)
                for (int x = 1; x < bitmap.Width; x += 8)
                    if (bitmap.GetPixel(x, y).GetBrightness() > .04) illuminated++;
            if (illuminated < 16) throw new InvalidOperationException("No usable image from Windows capture");
            using var buffer = new System.IO.MemoryStream();
            bitmap.Save(buffer, ImageFormat.Png);
            Console.WriteLine(Convert.ToBase64String(buffer.GetBuffer(), 0, checked((int)buffer.Length)));
            return 0;
        } catch (Exception ex) {
            Console.Error.WriteLine(ex.Message);
            return 1;
        }
    }
}
