# CompanionBot 桌面应用

Electron 壳，只做三件事：起一个窗口、起一个后端、退出时把后端收干净。
界面是现有的 `control/` 面板（HTML + Python），桌面上看到的就是它，不再用浏览器打开。

## 用户怎么用

1. 双击 `CompanionBot.exe`（或 `启动 CompanionBot.cmd`）。
2. 首次启动会自动生成数据目录与 `config.json`，然后弹一句「还差两步」：
   - 「模型接入」填 API Key 与模型 → 测试连接 → 保存（保存会自动重启陪玩核心）；
   - 「人设」写下角色设定。
   - 再去「QQ」页做预检、**由你本人登录小号**、挂接。面板不会自动登录任何账号。
3. 关窗口 = 收进托盘；托盘菜单可以再打开、打开数据目录、退出（退出会停掉后端与它托管的进程）。
4. 重复双击只会聚焦已有窗口（单实例）。

数据放在哪：

- 程序目录旁有 `data\` 文件夹时，它就是数据目录（便携模式，整个文件夹可以拷走）；
- 否则 `%APPDATA%\CompanionBot`（与面板、插件、DSH 插件用的是同一个目录）。

密钥只在数据目录里，不进程序目录，也不进日志。

## 开发运行（不打包）

前置：Node.js 20+ / npm、本机 Python 3.14（路径写在数据目录 `config.json` 的 `python` / `pythonw`）。

```powershell
cd desktop
npm install
npm start
```

开发态会 `spawn` Python 跑 `control/server.py`；打包态改用 `resources\backend\companionbot-backend\companionbot-backend.exe`，不需要用户装 Python。

可选环境变量：

```text
COMPANIONBOT_ROOT       程序目录，默认 desktop 的上一级
COMPANIONBOT_DATA       数据目录，默认 %APPDATA%\CompanionBot（程序目录旁有 data\ 时用它）
COMPANIONBOT_PORT       面板端口，默认 8123
COMPANIONBOT_PYTHON     开发态 pythonw.exe 路径
COMPANIONBOT_BACKEND    指定一个 sidecar exe（调试打包产物用）
```

## 打包

两步，先后端再外壳：

```powershell
# 1) 冻结面板后端（免 Python），产物在 packaging\dist\companionbot-backend\
pyinstaller --clean packaging\companionbot-backend.spec

# 2) 组装可双击的便携版，产物在 dist\CompanionBot\（约 360 MB）
powershell -File packaging\build_portable.ps1
```

`build_portable.ps1` 同时会把程序文件暂存到 `packaging\program\`，供 electron-builder 的
`extraResources` 复用；加 `-WithToolchain` 会把 `tools\dotnet6` / `tools\smapi` / `tools\ffmpeg`
（约 1.3 GB，星露谷与 TTS 的运行依赖）也塞进去，只有“目标机器什么都没有”时才需要。

安装包（NSIS）：

```powershell
cd desktop
npm run dist
```

`electron-builder` 首次运行要下载 NSIS / winCodeSign 工具链（GitHub），国内网络容易卡住；
卡住时先用便携版，等有网环境再重跑。**本轮在开发机上就是卡在这一步**，所以目前交付的是
`dist\CompanionBot\` 这个可直接双击的文件夹，不是安装包。

## 边界

- 只支持 Windows。
- 外壳不管业务：服务启停、连接器清单、插件启停、模型配置都在面板里，外壳坏了面板还能单独跑。
- 不打开 DSH 自己的网页界面（1120）。DSH 的 host 仍在本机监听，但面板与托盘都没有入口。
- 图标与自动更新还没接。
