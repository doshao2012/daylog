using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace DaylogSticky
{
    public class AppConfig
    {
        public string ServerUrl { get; set; }
        public string Password { get; set; }
        public string Theme { get; set; }
        public bool TopMost { get; set; }
        public int Left { get; set; }
        public int Top { get; set; }
        public int Width { get; set; }
        public int Height { get; set; }

        public AppConfig()
        {
            ServerUrl = "";
            Password = "";
            Theme = "yellow";
            TopMost = false;
            Left = -1;
            Top = -1;
            Width = 236;
            Height = 250;
        }
    }

    public class TodoItem
    {
        public int id { get; set; }
        public string text { get; set; }
        public int completed { get; set; }
        public string created_date { get; set; }
        public string completed_date { get; set; }

        public TodoItem()
        {
            text = "";
            created_date = "";
            completed_date = "";
        }
    }

    public class ThemePalette
    {
        public Color HeaderBg;
        public Color BodyBg;
        public Color Border;
        public Color Divider;
        public Color Text;
        public Color TextMuted;
        public Color TextDone;
        public Color Accent;
        public Color HoverBg;
        public Color Ring;
        public Color InputBg;
    }

    public class StickyForm : Form
    {
        // Win32 P/Invoke for DPI, rounded corners, and frameless drag/resize
        [DllImport("user32.dll")]
        private static extern bool ReleaseCapture();

        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        private const int WM_NCLBUTTONDOWN = 0xA1;
        private const int HT_CAPTION = 0x2;
        private const int WM_NCHITTEST = 0x84;
        private const int HTLEFT = 10;
        private const int HTRIGHT = 11;
        private const int HTTOP = 12;
        private const int HTTOPLEFT = 13;
        private const int HTTOPRIGHT = 14;
        private const int HTBOTTOM = 15;
        private const int HTBOTTOMLEFT = 16;
        private const int HTBOTTOMRIGHT = 17;
        private const int CS_DROPSHADOW = 0x00020000;
        private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        private const int DWMWCP_ROUND = 2;

        private const string AUTOSTART_KEY = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string AUTOSTART_NAME = "DaylogSticky";

        private readonly string configPath;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer();
        private AppConfig config = new AppConfig();
        private CookieContainer cookies = new CookieContainer();
        private HttpClient http;

        private List<TodoItem> activeTodos = new List<TodoItem>();
        private List<TodoItem> doneTodos = new List<TodoItem>();

        private Panel headerPanel;
        private Label btnAddIcon;
        private Label btnPin;
        private Label btnMenu;
        private Label btnClose;

        private Panel mainPanel;
        private Panel inputWrap;
        private TextBox txtNewTodo;
        private FlowLayoutPanel listPanel;

        private Panel setupPanel;
        private TextBox txtServerUrl;
        private TextBox txtPassword;
        private Button btnConnect;
        private Label lblSetupError;

        private ContextMenuStrip menu;
        private ToolStripMenuItem miThemeWhite;
        private ToolStripMenuItem miThemeYellow;
        private ToolStripMenuItem miThemeDark;
        private ToolStripMenuItem miTopMost;
        private ToolStripMenuItem miAutoStart;

        private Timer syncTimer;
        private bool isBusy = false;

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ClassStyle |= CS_DROPSHADOW;
                return cp;
            }
        }

        public StickyForm()
        {
            string appData = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "DaylogSticky"
            );
            Directory.CreateDirectory(appData);
            configPath = Path.Combine(appData, "config.json");

            LoadConfig();
            InitHttpClient();
            InitUi();
            ApplyTheme();

            this.TopMost = config.TopMost;
            this.StartPosition = FormStartPosition.Manual;
            this.MinimumSize = new Size(185, 155);
            this.Size = new Size(Math.Max(185, config.Width), Math.Max(155, config.Height));

            if (config.Left >= 0 && config.Top >= 0)
            {
                this.Location = new Point(config.Left, config.Top);
            }
            else
            {
                var area = Screen.PrimaryScreen.WorkingArea;
                this.Location = new Point(area.Right - this.Width - 18, area.Top + 18);
            }

            syncTimer = new Timer();
            syncTimer.Interval = 20000;
            syncTimer.Tick += async (s, e) =>
            {
                if (!setupPanel.Visible && !isBusy) await SyncTodosAsync(silent: true);
            };
            syncTimer.Start();

            this.Activated += async (s, e) =>
            {
                if (!setupPanel.Visible && !isBusy) await SyncTodosAsync(silent: true);
            };

            this.ResizeEnd += (s, e) => SaveConfig();
            this.FormClosing += (s, e) => SaveConfig();

            this.Shown += async (s, e) =>
            {
                TryApplyWin11RoundedCorners();
                if (string.IsNullOrWhiteSpace(config.ServerUrl))
                {
                    ShowSetupView("");
                }
                else
                {
                    ShowMainView();
                    await ConnectAndSyncAsync();
                }
            };
        }

        private void TryApplyWin11RoundedCorners()
        {
            try
            {
                int pref = DWMWCP_ROUND;
                DwmSetWindowAttribute(this.Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref pref, sizeof(int));
            }
            catch { }
        }

        private void InitHttpClient()
        {
            cookies = new CookieContainer();
            var handler = new HttpClientHandler
            {
                CookieContainer = cookies,
                UseCookies = true,
                AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate
            };
            http = new HttpClient(handler);
            http.Timeout = TimeSpan.FromSeconds(10);
        }

        private void LoadConfig()
        {
            try
            {
                if (File.Exists(configPath))
                {
                    string raw = File.ReadAllText(configPath, Encoding.UTF8);
                    var loaded = json.Deserialize<AppConfig>(raw);
                    if (loaded != null) config = loaded;
                }
            }
            catch { }
        }

        private void SaveConfig()
        {
            try
            {
                config.Left = this.Location.X;
                config.Top = this.Location.Y;
                config.Width = this.Width;
                config.Height = this.Height;
                File.WriteAllText(configPath, json.Serialize(config), Encoding.UTF8);
            }
            catch { }
        }

        private ThemePalette GetPalette()
        {
            if (config.Theme == "dark")
            {
                return new ThemePalette
                {
                    HeaderBg = Color.FromArgb(28, 32, 42),
                    BodyBg = Color.FromArgb(20, 23, 31),
                    Border = Color.FromArgb(44, 50, 66),
                    Divider = Color.FromArgb(36, 41, 54),
                    Text = Color.FromArgb(238, 242, 248),
                    TextMuted = Color.FromArgb(138, 148, 168),
                    TextDone = Color.FromArgb(90, 99, 118),
                    Accent = Color.FromArgb(96, 165, 250),
                    HoverBg = Color.FromArgb(30, 35, 48),
                    Ring = Color.FromArgb(84, 94, 118),
                    InputBg = Color.FromArgb(20, 23, 31)
                };
            }
            if (config.Theme == "white")
            {
                return new ThemePalette
                {
                    HeaderBg = Color.FromArgb(245, 247, 250),
                    BodyBg = Color.FromArgb(255, 255, 255),
                    Border = Color.FromArgb(224, 229, 236),
                    Divider = Color.FromArgb(238, 241, 246),
                    Text = Color.FromArgb(15, 23, 42),
                    TextMuted = Color.FromArgb(100, 116, 139),
                    TextDone = Color.FromArgb(156, 163, 175),
                    Accent = Color.FromArgb(37, 99, 235),
                    HoverBg = Color.FromArgb(245, 247, 251),
                    Ring = Color.FromArgb(196, 206, 220),
                    InputBg = Color.FromArgb(255, 255, 255)
                };
            }
            // Classic warm sticky-note yellow (matching user's reference screenshot)
            return new ThemePalette
            {
                HeaderBg = Color.FromArgb(255, 242, 171),
                BodyBg = Color.FromArgb(255, 250, 209),
                Border = Color.FromArgb(238, 224, 152),
                Divider = Color.FromArgb(242, 231, 168),
                Text = Color.FromArgb(42, 38, 30),
                TextMuted = Color.FromArgb(132, 120, 88),
                TextDone = Color.FromArgb(164, 153, 122),
                Accent = Color.FromArgb(190, 128, 32),
                HoverBg = Color.FromArgb(252, 244, 189),
                Ring = Color.FromArgb(182, 168, 120),
                InputBg = Color.FromArgb(255, 250, 209)
            };
        }

        private void InitUi()
        {
            this.FormBorderStyle = FormBorderStyle.None;
            this.ShowInTaskbar = true;
            this.Text = "Daylog 便签";
            this.DoubleBuffered = true;
            this.Padding = new Padding(1);
            this.Font = new Font("Microsoft YaHei UI", 9.5f);

            // Header bar (28px, like Windows Sticky Notes)
            headerPanel = new Panel
            {
                Dock = DockStyle.Top,
                Height = 28,
                Cursor = Cursors.SizeAll
            };
            headerPanel.MouseDown += Header_MouseDown;

            btnAddIcon = CreateHeaderBtn("+", "新建待办", 13.5f);
            btnAddIcon.Dock = DockStyle.Left;
            btnAddIcon.Width = 30;
            btnAddIcon.Click += (s, e) =>
            {
                if (!setupPanel.Visible) txtNewTodo.Focus();
            };

            btnClose = CreateHeaderBtn("×", "关闭", 13f);
            btnClose.Dock = DockStyle.Right;
            btnClose.Width = 28;
            btnClose.Click += (s, e) => this.Close();

            btnMenu = CreateHeaderBtn("···", "设置与主题", 11f);
            btnMenu.Dock = DockStyle.Right;
            btnMenu.Width = 28;
            btnMenu.Click += (s, e) =>
            {
                UpdateMenuChecks();
                menu.Show(btnMenu, new Point(0, btnMenu.Height));
            };

            btnPin = CreateHeaderBtn("钉", "始终置顶", 8.5f);
            btnPin.Dock = DockStyle.Right;
            btnPin.Width = 26;
            btnPin.Click += (s, e) => ToggleTopMost();

            headerPanel.Controls.Add(btnAddIcon);
            headerPanel.Controls.Add(btnPin);
            headerPanel.Controls.Add(btnMenu);
            headerPanel.Controls.Add(btnClose);

            // Context menu
            menu = new ContextMenuStrip();
            miThemeYellow = new ToolStripMenuItem("便签黄（默认）", null, (s, e) => SetTheme("yellow"));
            miThemeWhite = new ToolStripMenuItem("极简白", null, (s, e) => SetTheme("white"));
            miThemeDark = new ToolStripMenuItem("深色模式", null, (s, e) => SetTheme("dark"));
            miTopMost = new ToolStripMenuItem("始终置顶", null, (s, e) => ToggleTopMost());
            miAutoStart = new ToolStripMenuItem("开机自动启动", null, (s, e) => ToggleAutoStart());
            var miOpenWeb = new ToolStripMenuItem("打开完整网页（日历）", null, (s, e) => OpenFullWeb());
            var miConfig = new ToolStripMenuItem("修改服务器 / 密码", null, (s, e) => ShowSetupView(""));

            menu.Items.Add(miThemeYellow);
            menu.Items.Add(miThemeWhite);
            menu.Items.Add(miThemeDark);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(miTopMost);
            menu.Items.Add(miAutoStart);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(miOpenWeb);
            menu.Items.Add(miConfig);

            // Main view
            mainPanel = new Panel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(8, 4, 6, 6)
            };

            inputWrap = new Panel
            {
                Dock = DockStyle.Top,
                Height = 28,
                Padding = new Padding(2, 3, 2, 4)
            };
            inputWrap.Paint += (s, e) =>
            {
                var p = GetPalette();
                using (var pen = new Pen(p.Divider, 1))
                {
                    e.Graphics.DrawLine(pen, 0, inputWrap.Height - 1, inputWrap.Width, inputWrap.Height - 1);
                }
            };

            txtNewTodo = new TextBox
            {
                Dock = DockStyle.Fill,
                BorderStyle = BorderStyle.None,
                Font = new Font("Microsoft YaHei UI", 9.5f)
            };
            SetPlaceholder(txtNewTodo, "添加待办，回车保存...");
            txtNewTodo.KeyDown += async (s, e) =>
            {
                if (e.KeyCode == Keys.Enter)
                {
                    e.SuppressKeyPress = true;
                    string text = txtNewTodo.Text.Trim();
                    if (!string.IsNullOrEmpty(text))
                    {
                        txtNewTodo.Text = "";
                        await AddTodoAsync(text);
                    }
                }
            };
            inputWrap.Controls.Add(txtNewTodo);

            listPanel = new FlowLayoutPanel
            {
                Dock = DockStyle.Fill,
                FlowDirection = FlowDirection.TopDown,
                WrapContents = false,
                AutoScroll = true,
                Padding = new Padding(0, 4, 0, 4)
            };
            listPanel.SizeChanged += (s, e) => ResizeRows();

            mainPanel.Controls.Add(listPanel);
            mainPanel.Controls.Add(inputWrap);

            // Setup view (first launch / reconfigure)
            setupPanel = new Panel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(12, 10, 12, 10),
                Visible = false
            };

            var lblUrl = new Label
            {
                Text = "Daylog 服务器地址",
                Dock = DockStyle.Top,
                Height = 20,
                Font = new Font("Microsoft YaHei UI", 8.5f)
            };
            txtServerUrl = new TextBox
            {
                Dock = DockStyle.Top,
                Font = new Font("Microsoft YaHei UI", 9f),
                Text = string.IsNullOrEmpty(config.ServerUrl) ? "http://你的IP:3100" : config.ServerUrl
            };

            var spacer1 = new Panel { Dock = DockStyle.Top, Height = 8 };
            var lblPwd = new Label
            {
                Text = "访问密码",
                Dock = DockStyle.Top,
                Height = 20,
                Font = new Font("Microsoft YaHei UI", 8.5f)
            };
            txtPassword = new TextBox
            {
                Dock = DockStyle.Top,
                Font = new Font("Microsoft YaHei UI", 9f),
                UseSystemPasswordChar = true,
                Text = config.Password ?? ""
            };
            txtPassword.KeyDown += async (s, e) =>
            {
                if (e.KeyCode == Keys.Enter)
                {
                    e.SuppressKeyPress = true;
                    await HandleConnectClickAsync();
                }
            };

            var spacer2 = new Panel { Dock = DockStyle.Top, Height = 10 };
            btnConnect = new Button
            {
                Text = "连接并同步",
                Dock = DockStyle.Top,
                Height = 30,
                FlatStyle = FlatStyle.Flat,
                Cursor = Cursors.Hand,
                Font = new Font("Microsoft YaHei UI", 9f, FontStyle.Bold)
            };
            btnConnect.FlatAppearance.BorderSize = 0;
            btnConnect.Click += async (s, e) => await HandleConnectClickAsync();

            lblSetupError = new Label
            {
                Text = "",
                Dock = DockStyle.Top,
                Height = 36,
                ForeColor = Color.FromArgb(210, 50, 50),
                Font = new Font("Microsoft YaHei UI", 8f),
                Padding = new Padding(0, 6, 0, 0)
            };

            setupPanel.Controls.Add(lblSetupError);
            setupPanel.Controls.Add(btnConnect);
            setupPanel.Controls.Add(spacer2);
            setupPanel.Controls.Add(txtPassword);
            setupPanel.Controls.Add(lblPwd);
            setupPanel.Controls.Add(spacer1);
            setupPanel.Controls.Add(txtServerUrl);
            setupPanel.Controls.Add(lblUrl);

            this.Controls.Add(setupPanel);
            this.Controls.Add(mainPanel);
            this.Controls.Add(headerPanel);
        }

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, string lParam);

        private void SetPlaceholder(TextBox tb, string text)
        {
            tb.HandleCreated += (s, e) =>
            {
                SendMessage(tb.Handle, 0x1501, (IntPtr)1, text); // EM_SETCUEBANNER
            };
        }

        private Label CreateHeaderBtn(string text, string tip, float fontSize)
        {
            var lbl = new Label
            {
                Text = text,
                TextAlign = ContentAlignment.MiddleCenter,
                Cursor = Cursors.Hand,
                Font = new Font("Microsoft YaHei UI", fontSize)
            };
            var tt = new ToolTip();
            tt.SetToolTip(lbl, tip);
            lbl.MouseEnter += (s, e) => lbl.BackColor = Color.FromArgb(24, 0, 0, 0);
            lbl.MouseLeave += (s, e) => lbl.BackColor = Color.Transparent;
            return lbl;
        }

        private void Header_MouseDown(object sender, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left)
            {
                ReleaseCapture();
                SendMessage(this.Handle, WM_NCLBUTTONDOWN, (IntPtr)HT_CAPTION, IntPtr.Zero);
                SaveConfig();
            }
        }

        // Enable frameless resizing from all window edges
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCHITTEST)
            {
                base.WndProc(ref m);
                if ((int)m.Result == 1) // HTCLIENT
                {
                    Point pt = this.PointToClient(new Point(m.LParam.ToInt32()));
                    const int grip = 6;
                    if (pt.X <= grip && pt.Y <= grip) { m.Result = (IntPtr)HTTOPLEFT; return; }
                    if (pt.X >= ClientSize.Width - grip && pt.Y <= grip) { m.Result = (IntPtr)HTTOPRIGHT; return; }
                    if (pt.X <= grip && pt.Y >= ClientSize.Height - grip) { m.Result = (IntPtr)HTBOTTOMLEFT; return; }
                    if (pt.X >= ClientSize.Width - grip && pt.Y >= ClientSize.Height - grip) { m.Result = (IntPtr)HTBOTTOMRIGHT; return; }
                    if (pt.X <= grip) { m.Result = (IntPtr)HTLEFT; return; }
                    if (pt.X >= ClientSize.Width - grip) { m.Result = (IntPtr)HTRIGHT; return; }
                    if (pt.Y <= grip) { m.Result = (IntPtr)HTTOP; return; }
                    if (pt.Y >= ClientSize.Height - grip) { m.Result = (IntPtr)HTBOTTOM; return; }
                }
                return;
            }
            base.WndProc(ref m);
        }

        private void SetTheme(string theme)
        {
            config.Theme = theme;
            SaveConfig();
            ApplyTheme();
            RenderTodoList();
        }

        private void ToggleTopMost()
        {
            config.TopMost = !config.TopMost;
            this.TopMost = config.TopMost;
            SaveConfig();
            ApplyTheme();
        }

        private bool IsAutoStartEnabled()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(AUTOSTART_KEY, false))
                {
                    return key != null && key.GetValue(AUTOSTART_NAME) != null;
                }
            }
            catch { return false; }
        }

        private void ToggleAutoStart()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(AUTOSTART_KEY, true))
                {
                    if (key == null) return;
                    if (IsAutoStartEnabled())
                        key.DeleteValue(AUTOSTART_NAME, false);
                    else
                        key.SetValue(AUTOSTART_NAME, "\"" + Application.ExecutablePath + "\"");
                }
            }
            catch { }
        }

        private void UpdateMenuChecks()
        {
            miThemeYellow.Checked = config.Theme == "yellow";
            miThemeWhite.Checked = config.Theme == "white";
            miThemeDark.Checked = config.Theme == "dark";
            miTopMost.Checked = config.TopMost;
            miAutoStart.Checked = IsAutoStartEnabled();
        }

        private void OpenFullWeb()
        {
            if (!string.IsNullOrWhiteSpace(config.ServerUrl))
            {
                try { Process.Start(new ProcessStartInfo(config.ServerUrl) { UseShellExecute = true }); }
                catch { }
            }
        }

        private void ApplyTheme()
        {
            var p = GetPalette();
            this.BackColor = p.Border;
            headerPanel.BackColor = p.HeaderBg;
            mainPanel.BackColor = p.BodyBg;
            setupPanel.BackColor = p.BodyBg;
            inputWrap.BackColor = p.BodyBg;
            listPanel.BackColor = p.BodyBg;

            txtNewTodo.BackColor = p.InputBg;
            txtNewTodo.ForeColor = p.Text;

            btnAddIcon.ForeColor = p.TextMuted;
            btnMenu.ForeColor = p.TextMuted;
            btnClose.ForeColor = p.TextMuted;
            btnPin.ForeColor = config.TopMost ? p.Accent : p.TextMuted;
            btnPin.Font = new Font("Microsoft YaHei UI", 8.5f, config.TopMost ? FontStyle.Bold : FontStyle.Regular);

            foreach (Control c in setupPanel.Controls)
            {
                if (c is Label && c != lblSetupError) c.ForeColor = p.Text;
            }
            btnConnect.BackColor = p.Accent;
            btnConnect.ForeColor = Color.White;
            inputWrap.Invalidate();
        }

        private void ShowSetupView(string errorMsg)
        {
            mainPanel.Visible = false;
            setupPanel.Visible = true;
            lblSetupError.Text = errorMsg;
            if (!string.IsNullOrEmpty(config.ServerUrl)) txtServerUrl.Text = config.ServerUrl;
            txtPassword.Text = config.Password ?? "";
            txtServerUrl.Focus();
        }

        private void ShowMainView()
        {
            setupPanel.Visible = false;
            mainPanel.Visible = true;
        }

        private async Task HandleConnectClickAsync()
        {
            string url = txtServerUrl.Text.Trim().TrimEnd('/');
            if (!url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
                !url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                url = "http://" + url;
            }
            config.ServerUrl = url;
            config.Password = txtPassword.Text;
            lblSetupError.Text = "正在连接...";
            btnConnect.Enabled = false;

            try
            {
                InitHttpClient();
                bool ok = await LoginAsync();
                if (!ok)
                {
                    lblSetupError.Text = "密码错误或无法连接服务器";
                    return;
                }
                SaveConfig();
                ShowMainView();
                await SyncTodosAsync(silent: false);
            }
            catch (Exception ex)
            {
                lblSetupError.Text = "连接失败：" + ex.Message;
            }
            finally
            {
                btnConnect.Enabled = true;
            }
        }

        private string GetToday()
        {
            return DateTime.Now.ToString("yyyy-MM-dd");
        }

        private async Task<bool> LoginAsync()
        {
            string body = json.Serialize(new { password = config.Password ?? "" });
            var content = new StringContent(body, Encoding.UTF8, "application/json");
            var res = await http.PostAsync(config.ServerUrl + "/api/auth/login", content);
            return res.IsSuccessStatusCode;
        }

        private async Task ConnectAndSyncAsync()
        {
            try
            {
                await LoginAsync();
                await SyncTodosAsync(silent: false);
            }
            catch
            {
                ShowSetupView("无法连接服务器，请检查地址");
            }
        }

        private async Task SyncTodosAsync(bool silent)
        {
            if (string.IsNullOrWhiteSpace(config.ServerUrl)) return;
            isBusy = true;
            try
            {
                string url = config.ServerUrl + "/api/todos?today=" + Uri.EscapeDataString(GetToday());
                var res = await http.GetAsync(url);
                if (res.StatusCode == HttpStatusCode.Unauthorized)
                {
                    if (await LoginAsync())
                    {
                        res = await http.GetAsync(url);
                    }
                    else
                    {
                        if (!silent) ShowSetupView("密码已变更，请重新输入");
                        return;
                    }
                }
                if (!res.IsSuccessStatusCode) return;

                string raw = await res.Content.ReadAsStringAsync();
                var dict = json.Deserialize<Dictionary<string, object>>(raw);
                activeTodos = ParseList(dict.ContainsKey("active") ? dict["active"] : null);
                doneTodos = ParseList(dict.ContainsKey("completedToday") ? dict["completedToday"] : null);
                RenderTodoList();
            }
            catch { }
            finally
            {
                isBusy = false;
            }
        }

        private List<TodoItem> ParseList(object obj)
        {
            var list = new List<TodoItem>();
            var arr = obj as System.Collections.ArrayList;
            if (arr == null) return list;
            foreach (var item in arr)
            {
                var d = item as Dictionary<string, object>;
                if (d == null) continue;
                list.Add(new TodoItem
                {
                    id = Convert.ToInt32(d["id"]),
                    text = d.ContainsKey("text") && d["text"] != null ? d["text"].ToString() : "",
                    completed = d.ContainsKey("completed") ? Convert.ToInt32(d["completed"]) : 0
                });
            }
            return list;
        }

        private async Task AddTodoAsync(string text)
        {
            try
            {
                string body = json.Serialize(new { text = text, today = GetToday() });
                var res = await http.PostAsync(
                    config.ServerUrl + "/api/todos",
                    new StringContent(body, Encoding.UTF8, "application/json")
                );
                if (res.StatusCode == HttpStatusCode.Unauthorized && await LoginAsync())
                {
                    await http.PostAsync(
                        config.ServerUrl + "/api/todos",
                        new StringContent(body, Encoding.UTF8, "application/json")
                    );
                }
                await SyncTodosAsync(silent: true);
            }
            catch { }
        }

        private async Task ToggleTodoAsync(int id, bool completed)
        {
            try
            {
                string body = json.Serialize(new { completed = completed, today = GetToday() });
                var req = new HttpRequestMessage(new HttpMethod("PATCH"), config.ServerUrl + "/api/todos/" + id)
                {
                    Content = new StringContent(body, Encoding.UTF8, "application/json")
                };
                var res = await http.SendAsync(req);
                if (res.StatusCode == HttpStatusCode.Unauthorized && await LoginAsync())
                {
                    var req2 = new HttpRequestMessage(new HttpMethod("PATCH"), config.ServerUrl + "/api/todos/" + id)
                    {
                        Content = new StringContent(body, Encoding.UTF8, "application/json")
                    };
                    await http.SendAsync(req2);
                }
                await SyncTodosAsync(silent: true);
            }
            catch { }
        }

        private async Task DeleteTodoAsync(int id)
        {
            try
            {
                var res = await http.DeleteAsync(config.ServerUrl + "/api/todos/" + id);
                if (res.StatusCode == HttpStatusCode.Unauthorized && await LoginAsync())
                {
                    await http.DeleteAsync(config.ServerUrl + "/api/todos/" + id);
                }
                await SyncTodosAsync(silent: true);
            }
            catch { }
        }

        private void ResizeRows()
        {
            int w = Math.Max(100, listPanel.ClientSize.Width - 4);
            foreach (Control c in listPanel.Controls)
            {
                c.Width = w;
            }
        }

        private void RenderTodoList()
        {
            var p = GetPalette();
            listPanel.SuspendLayout();
            listPanel.Controls.Clear();

            int rowWidth = Math.Max(100, listPanel.ClientSize.Width - 4);

            foreach (var item in activeTodos)
            {
                listPanel.Controls.Add(CreateRowControl(item, false, rowWidth, p));
            }

            if (doneTodos.Count > 0)
            {
                if (activeTodos.Count > 0)
                {
                    var sep = new Panel { Width = rowWidth, Height = 8, Margin = new Padding(0, 2, 0, 2) };
                    sep.Paint += (s, e) =>
                    {
                        using (var pen = new Pen(p.Divider, 1) { DashStyle = DashStyle.Dot })
                        {
                            e.Graphics.DrawLine(pen, 2, 4, sep.Width - 4, 4);
                        }
                    };
                    listPanel.Controls.Add(sep);
                }

                foreach (var item in doneTodos)
                {
                    listPanel.Controls.Add(CreateRowControl(item, true, rowWidth, p));
                }
            }

            if (activeTodos.Count == 0 && doneTodos.Count == 0)
            {
                var empty = new Label
                {
                    Text = "今日暂无待办",
                    Width = rowWidth,
                    Height = 40,
                    TextAlign = ContentAlignment.MiddleCenter,
                    ForeColor = p.TextMuted,
                    Font = new Font("Microsoft YaHei UI", 8.5f)
                };
                listPanel.Controls.Add(empty);
            }

            listPanel.ResumeLayout();
        }

        private Control CreateRowControl(TodoItem item, bool isDone, int width, ThemePalette p)
        {
            var row = new Panel
            {
                Width = width,
                Margin = new Padding(0, 1, 0, 1),
                Cursor = Cursors.Hand,
                BackColor = Color.Transparent
            };

            var checkBox = new Panel
            {
                Width = 20,
                Height = 22,
                Location = new Point(2, 2),
                BackColor = Color.Transparent,
                Cursor = Cursors.Hand
            };
            checkBox.Paint += (s, e) =>
            {
                e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                var rect = new Rectangle(3, 4, 13, 13);
                if (isDone)
                {
                    using (var brush = new SolidBrush(p.Accent))
                        e.Graphics.FillEllipse(brush, rect);
                    using (var pen = new Pen(Color.White, 1.7f) { StartCap = LineCap.Round, EndCap = LineCap.Round })
                    {
                        e.Graphics.DrawLines(pen, new[] {
                            new PointF(6.2f, 10.6f),
                            new PointF(8.6f, 13.0f),
                            new PointF(13.0f, 8.0f)
                        });
                    }
                }
                else
                {
                    using (var pen = new Pen(p.Ring, 1.5f))
                        e.Graphics.DrawEllipse(pen, rect);
                }
            };

            var delBtn = new Label
            {
                Text = "×",
                Width = 18,
                Height = 20,
                TextAlign = ContentAlignment.MiddleCenter,
                ForeColor = p.TextMuted,
                BackColor = Color.Transparent,
                Cursor = Cursors.Hand,
                Visible = false,
                Font = new Font("Microsoft YaHei UI", 10f)
            };
            delBtn.Location = new Point(width - 20, 2);
            delBtn.Anchor = AnchorStyles.Top | AnchorStyles.Right;
            delBtn.Click += async (s, e) => await DeleteTodoAsync(item.id);

            var lbl = new Label
            {
                Text = item.text,
                Location = new Point(24, 3),
                MaximumSize = new Size(Math.Max(60, width - 46), 0),
                AutoSize = true,
                ForeColor = isDone ? p.TextDone : p.Text,
                Font = new Font("Microsoft YaHei UI", 9.5f, isDone ? FontStyle.Strikeout : FontStyle.Regular),
                BackColor = Color.Transparent,
                Cursor = Cursors.Hand
            };

            EventHandler toggleHandler = async (s, e) => await ToggleTodoAsync(item.id, !isDone);
            checkBox.Click += toggleHandler;
            lbl.Click += toggleHandler;
            row.Click += toggleHandler;

            EventHandler enterHandler = (s, e) =>
            {
                row.BackColor = p.HoverBg;
                delBtn.Visible = true;
            };
            EventHandler leaveHandler = (s, e) =>
            {
                if (!row.ClientRectangle.Contains(row.PointToClient(Cursor.Position)))
                {
                    row.BackColor = Color.Transparent;
                    delBtn.Visible = false;
                }
            };
            row.MouseEnter += enterHandler;
            checkBox.MouseEnter += enterHandler;
            lbl.MouseEnter += enterHandler;
            delBtn.MouseEnter += enterHandler;
            row.MouseLeave += leaveHandler;
            checkBox.MouseLeave += leaveHandler;
            lbl.MouseLeave += leaveHandler;
            delBtn.MouseLeave += leaveHandler;

            row.Controls.Add(checkBox);
            row.Controls.Add(lbl);
            row.Controls.Add(delBtn);

            int h = Math.Max(25, lbl.PreferredHeight + 7);
            row.Height = h;
            return row;
        }
    }

    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static void Main()
        {
            try { SetProcessDPIAware(); } catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new StickyForm());
        }
    }
}
