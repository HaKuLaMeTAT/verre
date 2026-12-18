using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;

// 针对 1909 原生操作后全局指针图案变透明。只读标准指针，不采集桌面。
internal static class CursorGuard
{
    [DllImport("user32.dll", EntryPoint = "LoadCursorW")]
    private static extern IntPtr LoadCursor(IntPtr instance, IntPtr id);
    [DllImport("user32.dll")]
    private static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr icon,
        int width, int height, int step, IntPtr brush, int flags);
    [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW")]
    private static extern bool SystemParametersInfo(uint action, uint param, IntPtr data, uint flags);

    private static bool Visible(IntPtr cursor, Bitmap bitmap, Color background)
    {
        using (var graphics = Graphics.FromImage(bitmap))
        {
            graphics.Clear(background);
            IntPtr dc = graphics.GetHdc();
            try
            {
                if (!DrawIconEx(dc, 0, 0, cursor, 64, 64, 0, IntPtr.Zero, 3))
                    throw new InvalidOperationException("Cannot draw cursor");
            }
            finally { graphics.ReleaseHdc(dc); }
        }
        for (int y = 0; y < 64; ++y)
            for (int x = 0; x < 64; ++x)
                if (bitmap.GetPixel(x, y).ToArgb() != background.ToArgb()) return true;
        return false;
    }

    private static int CountVisible()
    {
        int count = 0;
        using (var bitmap = new Bitmap(64, 64, PixelFormat.Format32bppRgb))
        {
            // 黑白两块底色都检查，避免将纯白或纯黑的自定义图案误判为透明。
            foreach (int id in new[] { 32512, 32513, 32514, 32649 })
            {
                IntPtr cursor = LoadCursor(IntPtr.Zero, new IntPtr(id));
                if (cursor == IntPtr.Zero) throw new InvalidOperationException("Cannot load cursor");
                if (Visible(cursor, bitmap, Color.Black) || Visible(cursor, bitmap, Color.White))
                    ++count;
            }
        }
        return count;
    }

    private static int Main(string[] args)
    {
        try
        {
            int before = CountVisible();
            if (args.Length == 1 && args[0] == "--watch")
            {
                Console.WriteLine("ready");
                Console.Out.Flush();
                // 宿主在操作完成时关闭管道。意外退出时也能收到 EOF，无需轮询。
                Console.ReadLine();
                if (before != 4 || CountVisible() != 0) return 0;
            }
            else if (args.Length == 1 && args[0] == "--restore")
            {
                if (before != 0) return 0;
            }
            else
            {
                Console.WriteLine(before);
                return before == 4 ? 0 : 1;
            }
            Thread.Sleep(180);
            if (CountVisible() != 0) return 0;
            // SPI_SETCURSORS 只重载已有方案，flags 为零，不写用户配置。
            if (!SystemParametersInfo(0x0057, 0, IntPtr.Zero, 0) || CountVisible() == 0) return 2;
            Console.WriteLine("restored");
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex.Message);
            return 2;
        }
    }
}
