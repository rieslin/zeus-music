# ZEUS MUSiC

自托管音乐播放器。ZEUS MUSiC 连接 Navidrome 等兼容 OpenSubsonic 接口的音乐服务器，在 Windows、macOS 与 iPhone 上播放自己的音乐库。

[English](#english)

## 功能

- 音乐库浏览：专辑、艺术家与歌单，支持搜索。音乐库按「分类/艺术家/专辑」的文件夹结构存放时，首页按分类文件夹分组显示。
- 播放：原生音频引擎直接播放服务器上的原始文件（FLAC、MP3、M4A 等），随机与循环，播放队列可调整顺序；退出时保存队列与进度，下次打开从原处继续。
- 歌词：优先使用服务器提供的歌词（内嵌或 .lrc 文件）；服务器没有时，可向公开歌词库 LRCLIB 查询，支持逐行同步显示。在线查询可在设置中关闭。
- 输出设备：可跟随系统设置，也可为本程序单独指定输出设备，例如蓝牙耳机。
- 深色与浅色主题，可跟随系统，背景色有五种可选；界面语言为中文与英文，可跟随系统。
- Windows：迷你播放器（横条与方形两种尺寸，可固定在最前）、嵌入任务栏的播放条、任务栏缩略图播放按钮、系统媒体控制与媒体键。
- macOS：菜单栏播放器、程序坞菜单、迷你播放器、「正在播放」与媒体键。
- iPhone：后台播放，锁屏、控制中心与灵动岛的播放控制，蓝牙与 AirPlay 设备选择。

## 使用要求

- 一台兼容 OpenSubsonic 接口的音乐服务器，推荐 [Navidrome](https://www.navidrome.org/) 0.64 或更新版本。按文件夹分类需要服务器报告文件的真实路径：Navidrome 中设置 `ND_SUBSONIC_DEFAULTREPORTREALPATH=true`，已连接过的播放器在网页「设置 → 播放器」中单独打开「报告真实路径」。
- 已测试的系统：Windows 11、macOS 27、iOS 27。Windows 版使用系统自带的 WebView2 运行时。

## 从源代码构建

程序基于 [Tauri 2](https://tauri.app/)：界面为 HTML、CSS 与 JavaScript（`app/ui/`），底层为 Rust（`app/src-tauri/`）。

准备：Node.js 20 或更新版本、Rust 稳定版（经 rustup 安装）；Windows 另需 Visual Studio 生成工具（C++ 桌面开发）；macOS 与 iOS 另需 Xcode。

```
cd app
npm install
```

| 平台 | 命令 | 产物 |
|---|---|---|
| Windows | `npm run tauri -- build --no-bundle` | `src-tauri/target/release/zeus-music.exe` |
| macOS | `npm run tauri -- build --bundles app` | `src-tauri/target/release/bundle/macos/ZEUS MUSiC.app` |
| iOS | `npm run tauri -- ios build` | 需在 `src-tauri/tauri.conf.json` 中填入自己的 Apple 开发团队编号 |

开发时可运行 `npm run tauri -- dev`。界面文字全部放在 `app/i18n/zh.json` 与 `en.json` 两份文字表中，代码里只写文字的编号；新增或修改文字时须两份表同时更新。`node app/tools/check-i18n.mjs` 检查两份表是否一致、有无未用到的条目，以及代码中是否写入了文字。

## 高级设置

程序的默认设置在 `app/config/defaults.json`，包括各种背景色的色值、网络与歌词查询的超时、歌词库地址、按文件夹分类的条件与分类的英文名，以及判断古典、原声与纯音乐所用的词。如需更改，在程序的配置文件夹中新建 `config.json`，只写需要更改的项，结构与默认设置相同，重新打开程序后生效。配置文件夹在 Windows 上为 `%APPDATA%\net.zeusinsights.music`，在 macOS 上为 `~/Library/Application Support/net.zeusinsights.music`。例如改用自建的 LRCLIB 服务查询歌词：

```json
{ "lyrics": { "lrclib": "https://lrclib.example.com/api" } }
```

## 隐私

程序只与用户指定的音乐服务器通信。本机保存服务器地址、用户名与由密码生成的访问令牌，令牌存放在 Windows 凭据管理器或 Apple 钥匙串中，密码本身不保存。启用在线歌词查询时，程序会向 LRCLIB（lrclib.net）发送曲名、艺术家、专辑名与时长。

## 许可

© 2026 Zeus Insights

ZEUS MUSiC 是自由软件，依据 GNU 通用公共许可证第 3 版（GPL-3.0）发布，全文见 [LICENSE](LICENSE)。任何人均可使用、修改和再发布本软件；发布修改版时，须以同一许可证发布并提供源代码。依据该许可证第 7 条第 (e) 项，本许可不授予使用「ZEUS MUSiC」名称、字标与图标的权利，发布修改版时请改用其他名称与图标。

---

## English

ZEUS MUSiC is a self-hosted music player. It connects to Navidrome and other OpenSubsonic-compatible music servers and plays your own library on Windows, macOS and iPhone.

### Features

- Library browsing by album, artist and playlist, with search. When the library is stored as Category/Artist/Album folders, the home page groups albums by category.
- A native audio engine that plays the original files from the server (FLAC, MP3, M4A and more), with shuffle, repeat and a reorderable queue. The queue and position are saved on exit and restored on the next launch.
- Lyrics from the server (embedded or .lrc files), with optional lookup in the public LRCLIB database and line-by-line sync. Online lookup can be turned off in Settings.
- Output selection: follow the system setting, or send this app's audio to a chosen device such as Bluetooth headphones.
- Dark and light themes with a choice of five background colours, and Chinese and English interface; theme and language can follow the system.
- Windows: mini player in bar and square sizes with keep-on-top, a player strip in the taskbar, taskbar thumbnail buttons, system media controls and media keys.
- macOS: menu bar player, Dock menu, mini player, Now Playing and media keys.
- iPhone: background playback, controls on the Lock Screen, in Control Center and the Dynamic Island, and Bluetooth and AirPlay device selection.

### Requirements

- An OpenSubsonic-compatible server; [Navidrome](https://www.navidrome.org/) 0.64 or later is recommended. Folder grouping requires the server to report real file paths: set `ND_SUBSONIC_DEFAULTREPORTREALPATH=true` in Navidrome, and for players that have already connected, turn on "Report Real Path" under Settings → Players in the Navidrome web interface.
- Tested on Windows 11, macOS 27 and iOS 27. The Windows version uses the WebView2 runtime included with the system.

### Building from source

ZEUS MUSiC is built with [Tauri 2](https://tauri.app/): the interface is plain HTML, CSS and JavaScript (`app/ui/`) and the native layer is Rust (`app/src-tauri/`).

Prerequisites: Node.js 20 or later and stable Rust via rustup; on Windows, Visual Studio Build Tools with the C++ desktop workload; on macOS and for iOS, Xcode.

```
cd app
npm install
```

| Platform | Command | Output |
|---|---|---|
| Windows | `npm run tauri -- build --no-bundle` | `src-tauri/target/release/zeus-music.exe` |
| macOS | `npm run tauri -- build --bundles app` | `src-tauri/target/release/bundle/macos/ZEUS MUSiC.app` |
| iOS | `npm run tauri -- ios build` | Set your own Apple development team in `src-tauri/tauri.conf.json` first |

Use `npm run tauri -- dev` during development. All interface text lives in `app/i18n/zh.json` and `en.json`, and the code refers to it by key; add or change text in both tables. `node app/tools/check-i18n.mjs` checks that the tables match, that every entry is used, and that no text is written into the code.

### Advanced settings

The defaults live in `app/config/defaults.json`: the colours of each background, network and lyrics timeouts, the lyrics service, the rules for grouping albums by folder and the English names of category folders, and the words that identify classical music, soundtracks and instrumental tracks. To change any of them, create `config.json` in the app's configuration folder with only the keys you want to change, in the same structure as the defaults, and restart the app. The folder is `%APPDATA%\net.zeusinsights.music` on Windows and `~/Library/Application Support/net.zeusinsights.music` on macOS. For example, to look up lyrics on a self-hosted LRCLIB server:

```json
{ "lyrics": { "lrclib": "https://lrclib.example.com/api" } }
```

### Privacy

The app talks only to the music server you choose. It stores the server address, user name and an access token derived from your password, keeping the token in Windows Credential Manager or the Apple Keychain; the password itself is never stored. When online lyrics lookup is on, the track title, artist, album and duration are sent to LRCLIB (lrclib.net).

### License

© 2026 Zeus Insights

ZEUS MUSiC is free software under the [GNU General Public License version 3](LICENSE). You may use, modify and redistribute it; a modified version that is distributed must be released under the same license, with its source code. Under section 7(e) of the license, no rights are granted to use the name "ZEUS MUSiC", its wordmark or its icon; please give a modified version its own name and icon.
