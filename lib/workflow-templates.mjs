// 星辉委托板 · 巡航流程动作积木库与开箱预设（借鉴 ok-script 分类模板思路，零 Python 依赖）

export const ACTION_CATEGORIES = [
  { id: "adb", label: "模拟器 / ADB", icon: "📱" },
  { id: "window", label: "窗口与进程", icon: "🪟" },
  { id: "input", label: "桌面键鼠", icon: "🖱️" },
  { id: "vision", label: "视觉与特征", icon: "👁️" },
  { id: "control", label: "控制与循环", icon: "⏱️" },
  { id: "script", label: "脚本与播报", icon: "🚀" }
];

export const ACTION_CATALOG = [
  // ===== 1. 模拟器 / ADB =====
  {
    type: "adb_launch_mumu",
    category: "adb",
    name: "启动 MuMu 模拟器实例",
    icon: "📱",
    summary: "检查并启动指定编号的 MuMu 模拟器实例",
    defaultParams: {
      mumuManager: "",
      vmIndex: 0,
      waitSeconds: 18
    },
    fields: [
      { key: "mumuManager", label: "MuMuManager 路径", kind: "text", placeholder: "留空自动探测常见安装路径" },
      { key: "vmIndex", label: "实例编号 (-v)", kind: "integer", min: 0, max: 32 },
      { key: "waitSeconds", label: "启动后等待秒数", kind: "integer", min: 0, max: 120 }
    ]
  },
  {
    type: "adb_wait",
    category: "adb",
    name: "连接并等待 ADB 就绪",
    icon: "🔌",
    summary: "连接指定 ADB 地址并轮询直到设备在线",
    defaultParams: {
      adbExe: "",
      addr: "127.0.0.1:16384",
      timeoutSec: 45
    },
    fields: [
      { key: "adbExe", label: "adb.exe 路径", kind: "text", placeholder: "可填 adb 或本机完整路径" },
      { key: "addr", label: "设备地址 (ip:port)", kind: "text", placeholder: "如 127.0.0.1:16384" },
      { key: "timeoutSec", label: "超时秒数", kind: "integer", min: 5, max: 180 }
    ]
  },
  {
    type: "adb_stop_app",
    category: "adb",
    name: "ADB 强制关闭应用",
    icon: "🛑",
    summary: "关闭模拟器内可能冲突的其他游戏包名（支持多个逗号分隔）",
    defaultParams: {
      adbExe: "",
      addr: "127.0.0.1:16384",
      packages: "com.hypergryph.arknights.bilibili, com.bilibili.star.bili"
    },
    fields: [
      { key: "adbExe", label: "adb.exe 路径", kind: "text" },
      { key: "addr", label: "设备地址", kind: "text" },
      { key: "packages", label: "应用包名（多个用逗号分隔）", kind: "text", placeholder: "com.xxx.app1, com.xxx.app2" }
    ]
  },
  {
    type: "adb_start_app",
    category: "adb",
    name: "ADB 启动指定游戏",
    icon: "🎮",
    summary: "通过 monkey / am 启动模拟器内目标游戏并等待加载",
    defaultParams: {
      adbExe: "",
      addr: "127.0.0.1:16384",
      pkg: "com.bilibili.priconne",
      waitSeconds: 18
    },
    fields: [
      { key: "adbExe", label: "adb.exe 路径", kind: "text" },
      { key: "addr", label: "设备地址", kind: "text" },
      { key: "pkg", label: "目标游戏包名", kind: "text", placeholder: "如 com.bilibili.priconne" },
      { key: "waitSeconds", label: "启动后等待加载秒数", kind: "integer", min: 0, max: 120 }
    ]
  },
  {
    type: "adb_tap_ratio",
    category: "adb",
    name: "ADB 按屏幕比例点击",
    icon: "👆",
    summary: "自动读取设备分辨率并按 (xRatio, yRatio) 精确点击（适配多分辨率与虚拟屏）",
    defaultParams: {
      adbExe: "",
      addr: "127.0.0.1:16384",
      xRatio: 0.5,
      yRatio: 0.889,
      repeat: 1,
      intervalSec: 2.5,
      displayId: ""
    },
    fields: [
      { key: "adbExe", label: "adb.exe 路径", kind: "text" },
      { key: "addr", label: "设备地址", kind: "text" },
      { key: "xRatio", label: "横向比例 (0~1)", kind: "number", min: 0, max: 1, step: 0.001 },
      { key: "yRatio", label: "纵向比例 (0~1)", kind: "number", min: 0, max: 1, step: 0.001 },
      { key: "repeat", label: "重复点击次数", kind: "integer", min: 1, max: 30 },
      { key: "intervalSec", label: "每次间隔秒数", kind: "number", min: 0.2, max: 60, step: 0.5 },
      { key: "displayId", label: "指定 Display ID（留空自动）", kind: "text", placeholder: "留空自动探测或走默认屏" }
    ]
  },
  {
    type: "adb_keyevent",
    category: "adb",
    name: "ADB 发送按键事件",
    icon: "⌨️",
    summary: "向模拟器发送 Android 按键（如返回键 4、HOME 键 3）",
    defaultParams: {
      adbExe: "",
      addr: "127.0.0.1:16384",
      keycode: "4"
    },
    fields: [
      { key: "adbExe", label: "adb.exe 路径", kind: "text" },
      { key: "addr", label: "设备地址", kind: "text" },
      { key: "keycode", label: "KeyEvent 码（4=返回, 3=HOME）", kind: "text" }
    ]
  },

  // ===== 2. 窗口与进程 =====
  {
    type: "win_kill_process",
    category: "window",
    name: "关闭干扰/残留进程",
    icon: "🧹",
    summary: "安全关闭指定进程名（例如关闭 Outlook 弹窗或清理卡死旧进程）",
    defaultParams: {
      processNames: "olk.exe",
      ignoreMissing: true
    },
    fields: [
      { key: "processNames", label: "进程名（多个逗号分隔）", kind: "text", placeholder: "如 olk.exe, Game.exe" },
      { key: "ignoreMissing", label: "进程未运行时静默忽略", kind: "boolean" }
    ]
  },
  {
    type: "win_launch",
    category: "window",
    name: "启动外部程序 / 批处理",
    icon: "📂",
    summary: "启动指定 .exe / .bat / .ps1（可选等待退出或后台拉起）",
    defaultParams: {
      filePath: "",
      args: "",
      workingDir: "",
      waitForExit: false,
      waitAfterSec: 3
    },
    fields: [
      { key: "filePath", label: "程序路径", kind: "text", placeholder: "支持绝对路径或相对脚本目录" },
      { key: "args", label: "命令行参数（可选）", kind: "text" },
      { key: "workingDir", label: "工作目录（留空继承）", kind: "text" },
      { key: "waitForExit", label: "等待程序运行结束再继续", kind: "boolean" },
      { key: "waitAfterSec", label: "启动后等待秒数", kind: "integer", min: 0, max: 120 }
    ]
  },
  {
    type: "win_focus",
    category: "window",
    name: "激活并置顶指定窗口",
    icon: "🪟",
    summary: "按窗口标题关键字找到目标窗口并恢复置顶",
    defaultParams: {
      titleKeyword: "",
      waitTimeoutSec: 10
    },
    fields: [
      { key: "titleKeyword", label: "窗口标题关键字", kind: "text", placeholder: "例如 公主连结 / 异环 / MuMu" },
      { key: "waitTimeoutSec", label: "最多等待秒数", kind: "integer", min: 1, max: 120 }
    ]
  },
  {
    type: "win_shell",
    category: "window",
    name: "执行 PowerShell 自定义脚本",
    icon: "💻",
    summary: "在当前游戏目录下执行自定义 PowerShell 语句或片段",
    defaultParams: {
      script: "Write-Output '自定义步骤执行中...'",
      timeoutSec: 60
    },
    fields: [
      { key: "script", label: "PowerShell 脚本内容", kind: "multiline", placeholder: "可直接写多行 PowerShell" },
      { key: "timeoutSec", label: "超时秒数", kind: "integer", min: 5, max: 600 }
    ]
  },

  // ===== 3. 桌面键鼠 =====
  {
    type: "mouse_click_ratio",
    category: "input",
    name: "按屏幕/窗口比例点击",
    icon: "🎯",
    summary: "按相对比例 (0~1) 移动并左键点击目标窗口（不填窗口则按全屏比例）",
    defaultParams: {
      titleKeyword: "",
      xRatio: 0.5,
      yRatio: 0.5,
      button: "left",
      repeat: 1,
      intervalSec: 1
    },
    fields: [
      { key: "titleKeyword", label: "目标窗口标题（留空按主屏）", kind: "text" },
      { key: "xRatio", label: "横向比例 (0~1)", kind: "number", min: 0, max: 1, step: 0.001 },
      { key: "yRatio", label: "纵向比例 (0~1)", kind: "number", min: 0, max: 1, step: 0.001 },
      { key: "button", label: "鼠标按键", kind: "select", options: ["left", "right", "double"] },
      { key: "repeat", label: "重复次数", kind: "integer", min: 1, max: 20 },
      { key: "intervalSec", label: "间隔秒数", kind: "number", min: 0.1, max: 30, step: 0.2 }
    ]
  },
  {
    type: "mouse_click_abs",
    category: "input",
    name: "按绝对像素坐标点击",
    icon: "🖱️",
    summary: "在主屏幕精确像素坐标 (x, y) 执行鼠标点击",
    defaultParams: {
      x: 960,
      y: 540,
      button: "left"
    },
    fields: [
      { key: "x", label: "X 像素坐标", kind: "integer", min: 0, max: 7680 },
      { key: "y", label: "Y 像素坐标", kind: "integer", min: 0, max: 4320 },
      { key: "button", label: "鼠标按键", kind: "select", options: ["left", "right", "double"] }
    ]
  },
  {
    type: "key_press",
    category: "input",
    name: "发送键盘按键 / 热键",
    icon: "⌨️",
    summary: "向当前前台窗口发送按键（如 {ESC}、{ENTER}、%{F4}）",
    defaultParams: {
      keys: "{ESC}",
      repeat: 1,
      intervalSec: 0.5
    },
    fields: [
      { key: "keys", label: "按键表达式 (SendKeys)", kind: "text", placeholder: "如 {ESC} / {ENTER} / ^a / %{F4}" },
      { key: "repeat", label: "重复次数", kind: "integer", min: 1, max: 20 },
      { key: "intervalSec", label: "间隔秒数", kind: "number", min: 0.1, max: 15, step: 0.2 }
    ]
  },

  // ===== 4. 视觉与特征（参考 ok-nte 模板匹配） =====
  {
    type: "visual_find_click",
    category: "vision",
    name: "找图并点击（特征模板）",
    icon: "🔍",
    summary: "在当前屏幕匹配已标注的截图特征模板，找到后自动点击中心点",
    defaultParams: {
      templateId: "",
      threshold: 0.85,
      timeoutSec: 12,
      offsetX: 0,
      offsetY: 0,
      optional: true
    },
    fields: [
      { key: "templateId", label: "选择截图特征模板", kind: "template" },
      { key: "threshold", label: "相似度阈值 (0.5~0.99)", kind: "number", min: 0.5, max: 0.99, step: 0.01 },
      { key: "timeoutSec", label: "最多寻找秒数", kind: "integer", min: 1, max: 120 },
      { key: "offsetX", label: "点击 X 偏移 (px)", kind: "integer", min: -500, max: 500 },
      { key: "offsetY", label: "点击 Y 偏移 (px)", kind: "integer", min: -500, max: 500 },
      { key: "optional", label: "未找到时跳过不报错（适合偶发弹窗）", kind: "boolean" }
    ]
  },
  {
    type: "visual_wait_template",
    category: "vision",
    name: "等待画面特征出现",
    icon: "👁️",
    summary: "轮询屏幕直到指定截图特征出现后再继续下一步",
    defaultParams: {
      templateId: "",
      threshold: 0.85,
      timeoutSec: 30,
      optional: false
    },
    fields: [
      { key: "templateId", label: "选择截图特征模板", kind: "template" },
      { key: "threshold", label: "相似度阈值 (0.5~0.99)", kind: "number", min: 0.5, max: 0.99, step: 0.01 },
      { key: "timeoutSec", label: "超时秒数", kind: "integer", min: 2, max: 300 },
      { key: "optional", label: "超时后继续执行（不中断流程）", kind: "boolean" }
    ]
  },

  // ===== 5. 控制与循环 =====
  {
    type: "ctrl_sleep",
    category: "control",
    name: "固定等待",
    icon: "⏱️",
    summary: "暂停指定秒数（用于等待游戏加载或动画播完）",
    defaultParams: {
      seconds: 5,
      reason: "等待界面加载完成"
    },
    fields: [
      { key: "seconds", label: "等待秒数", kind: "number", min: 0.2, max: 600, step: 0.5 },
      { key: "reason", label: "备注说明", kind: "text" }
    ]
  },

  // ===== 6. 脚本与播报 =====
  {
    type: "run_core_script",
    category: "script",
    name: "运行本游戏核心脚本并监控日志",
    icon: "🚀",
    summary: "调用星辉委托板原生核心运行器启动本游戏主脚本，自动接管日志监控、卡死检测与异常干预",
    defaultParams: {
      exeOverride: "",
      argsOverride: "",
      note: "启动主自动化脚本并等待其日志完成信号或正常退出"
    },
    fields: [
      { key: "exeOverride", label: "覆盖启动程序（留空用本游戏默认 exe）", kind: "text", placeholder: "留空则使用脚本库默认配置" },
      { key: "argsOverride", label: "覆盖命令行参数（空格分隔，留空用默认）", kind: "text", placeholder: "如 main.py -t DailyTask -e" },
      { key: "note", label: "步骤说明", kind: "text" }
    ]
  },
  {
    type: "notify_qq",
    category: "script",
    name: "发送 QQ 进度播报",
    icon: "🔔",
    summary: "通过 SnowLuma 向 QQ 发送一条自定义进度消息",
    defaultParams: {
      message: "【星辉委托板】前置步骤完成，正在执行核心日常~"
    },
    fields: [
      { key: "message", label: "播报内容", kind: "text" }
    ]
  },
  {
    type: "log_note",
    category: "script",
    name: "记录运行日志标记",
    icon: "📝",
    summary: "向「运行监控」日志流输出一条可读节点标记",
    defaultParams: {
      text: "已完成前置准备，进入下一阶段"
    },
    fields: [
      { key: "text", label: "日志正文", kind: "text" }
    ]
  }
];

// 公开版内置复用预设库（仅保留不含任何本机个人路径的纯通用模板；具体模拟器/游戏步骤可按本机环境自建）
export const WORKFLOW_PRESETS = [
  {
    id: "pc-clean-and-run",
    name: "PC 游戏前置防抢焦（关干扰进程）+ 启动核心脚本",
    badge: "PC 通用",
    tags: ["窗口防干扰", "PC 日常"],
    description: "适合桌面端自动化脚本：先关闭容易弹窗抢焦点的后台进程，等待桌面稳定后再启动核心日常脚本（具体进程名可按本机情况调整）。",
    steps: [
      {
        type: "win_kill_process",
        title: "关闭易弹窗抢焦的后台进程（示例：olk.exe）",
        enabled: true,
        params: { processNames: "olk.exe", ignoreMissing: true }
      },
      {
        type: "ctrl_sleep",
        title: "等待桌面稳定",
        enabled: true,
        params: { seconds: 2, reason: "等待窗口清理完毕" }
      },
      {
        type: "run_core_script",
        title: "运行本游戏核心日常脚本",
        enabled: true,
        params: { exeOverride: "", argsOverride: "", note: "按脚本库默认配置启动并监控日志" }
      }
    ]
  },
  {
    id: "visual-popup-dismiss",
    name: "视觉找图过弹窗 + 启动主脚本模板",
    badge: "视觉找图",
    tags: ["截图模板", "弹窗跳过"],
    description: "结合「截图特征模板」：先在本机截屏框选开屏公告/关闭按钮作为特征图，运行时检测到即自动点击，未出现则静默跳过，再运行主脚本。",
    steps: [
      {
        type: "visual_find_click",
        title: "检测到开屏「关闭」按钮则自动点击",
        enabled: true,
        params: { templateId: "", threshold: 0.85, timeoutSec: 12, offsetX: 0, offsetY: 0, optional: true }
      },
      {
        type: "ctrl_sleep",
        title: "等待主界面稳定",
        enabled: true,
        params: { seconds: 3, reason: "等待弹窗关闭动画" }
      },
      {
        type: "run_core_script",
        title: "运行本游戏核心脚本",
        enabled: true,
        params: { exeOverride: "", argsOverride: "", note: "进入核心自动化流程" }
      }
    ]
  }
];
