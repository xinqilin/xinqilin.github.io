---
title: "fnm 安裝與設定，以及從 nvm 搬過來"
date: 2026-11-29
draft: false
author: Bill.Lin
description: "fnm（Fast Node Manager）安裝與設定筆記：Homebrew 與安裝腳本、fnm env 與 --use-on-cd 自動切換版本、.nvmrc 相容性，以及從 nvm 搬到 fnm 的指令對照與遷移步驟"
categories: ["Linux"]
tags: ["Node.js", "fnm", "nvm", "zsh", "macOS"]
---

nvm 是一支幾千行的 shell script，每開一個終端機都要 `source` 一次，`.zshrc` 一長，開新分頁就感覺得到在等。fnm（Fast Node Manager）是用 Rust 寫的單一執行檔，做的事和 nvm 一樣：裝多個 Node.js 版本、依專案切換；它也讀 `.nvmrc`，指令名稱幾乎一樣，所以從 nvm 搬過去的成本很低。

這篇先講 fnm 的安裝和 shell 設定，再講從 nvm 搬過來要做哪些事。先看 fnm 在開終端機和 `cd` 時做了什麼，後面的設定才知道每一行在幹嘛：

```diagram
title: 開終端機、cd 進專案，fnm 做了哪些事
actors: Z zsh | F fnm | L shell 專屬連結 | P 專案目錄
Z -> F: fnm env
  開新終端機時，.zshrc 裡的 eval 會先執行 fnm env --use-on-cd。
F -> L: 建立，指向 default
  fnm 替這個 shell 建一個專屬的 symlink，先指向 default 版本的安裝目錄。每個終端機視窗各有一條。
F --> Z: PATH 與 cd hook
  fnm 把設定印成 shell 指令：PATH 最前面加上這條連結的 bin、設定 FNM_MULTISHELL_PATH 等變數，再掛上 zsh 的 chpwd hook。印完 fnm 就結束了，沒有常駐的程序。
note Z: cd ~/shop-api
  切進一個專案目錄，裡面的 .nvmrc 寫著 20。
Z -> F: fnm use
  預設的 local 模式下，chpwd hook 看到目錄裡有 .nvmrc、.node-version 或 package.json，才呼叫 fnm use --silent-if-unchanged；recursive 模式則是每次 cd 都呼叫。
F -> P: 讀版本檔
  fnm 依序找 .nvmrc、.node-version，都沒有才看 package.json 的 engines.node。
P --> F: 20
  讀到 20，fnm 從已安裝的版本裡挑最新的 v20.x。沒裝的話，它會在終端機問你要不要現在裝。
F -> L: 改指向 v20 [ok]
  fnm 把這條連結改指到 v20 的安裝目錄。PATH 一個字都沒改，改的只有連結指向哪裡。
note Z: node -v 拿到 v20 [ok]
  下一個 node 指令走同一條 PATH，拿到的就是 v20。其他終端機視窗有自己的連結，版本互不影響。
```

和 nvm 的差別就在這裡：nvm 是把整支 script 載進每個 shell，切版本時改寫 `PATH`；fnm 平常不在 shell 裡，只在開終端機和 `cd` 時被叫起來一下，切版本也只是換一條 symlink 的目標。

---

## 安裝

### macOS：Homebrew

```bash
brew install fnm
fnm --version

# 之後升級
brew upgrade fnm
```

官方 README 已經把 macOS 上的安裝腳本標成不建議，改推 Homebrew。Homebrew 只負責把執行檔放好，**shell 設定要自己加**，見下一節。

### Linux：安裝腳本

```bash
# 需要 curl 和 unzip
curl -fsSL https://fnm.vercel.app/install | bash
```

這支腳本會把 fnm 裝到 `$XDG_DATA_HOME/fnm`（沒設就是 `~/.local/share/fnm`），並自動在 shell 設定檔裡加上載入 fnm 的幾行。兩個常用參數：

| 參數 | 用途 |
|---|---|
| `--install-dir <路徑>` | 改安裝位置 |
| `--skip-shell` | 不要動 shell 設定檔，例如升級時、或想自己管 `.zshrc` |

```bash
# 升級：重跑一次腳本，但不要再改設定檔
curl -fsSL https://fnm.vercel.app/install | bash -s -- --skip-shell
```

不想直接把網路上的腳本 pipe 給 bash，就先存檔、看過內容再執行：`curl -fsSL https://fnm.vercel.app/install -o fnm-install.sh`，讀完再 `bash fnm-install.sh`。Linux 上也可以用 Homebrew 安裝，或到 GitHub Releases 下載執行檔自己放進 `PATH`。

腳本自動加的那幾行不一定帶 `--use-on-cd`，裝完打開設定檔確認一下，照下一節的寫法補齊。

### Windows

```powershell
winget install Schniz.fnm
# 或
scoop install fnm
choco install fnm
```

PowerShell 的設定寫在 profile 裡（`$PROFILE` 指向的檔案），見下一節。

---

## 設定 shell

fnm 要靠 `fnm env` 的輸出才能運作：沒有 eval 這一行，`fnm use` 會直接報錯，告訴你環境變數沒設定。各 shell 的寫法：

```bash
# zsh：~/.zshrc
eval "$(fnm env --use-on-cd --version-file-strategy=recursive --shell zsh)"

# bash：~/.bashrc
eval "$(fnm env --use-on-cd --version-file-strategy=recursive --shell bash)"
```

```fish
# fish：~/.config/fish/conf.d/fnm.fish
fnm env --use-on-cd --version-file-strategy=recursive --shell fish | source
```

```powershell
# PowerShell：$PROFILE
fnm env --use-on-cd --version-file-strategy=recursive --shell powershell | Out-String | Invoke-Expression
```

改完開一個新的終端機（或 `exec zsh`）才會生效。這一行放在其他改 `PATH` 的設定之後，fnm 加的路徑才會排在最前面。

### 參數怎麼選

| 參數 | 環境變數 | 預設 | 說明 |
|---|---|---|---|
| `--use-on-cd` | — | 關 | `cd` 時依版本檔自動切換。官方標為強烈建議，不開就得每次手動 `fnm use` |
| `--version-file-strategy` | `FNM_VERSION_FILE_STRATEGY` | `local` | `local` 只看目前目錄；`recursive` 會往上層目錄找版本檔，monorepo 的子目錄也吃得到根目錄的 `.nvmrc`。官方也標為強烈建議 |
| `--resolve-engines` | `FNM_RESOLVE_ENGINES` | 開（1.38.0 起） | 沒有 `.nvmrc`、`.node-version` 時，讀 `package.json` 的 `engines.node`，挑符合範圍的最新版本；要關掉寫 `--resolve-engines=false` |
| `--node-dist-mirror` | `FNM_NODE_DIST_MIRROR` | `https://nodejs.org/dist` | 公司網路連不到官方站時，改用內部鏡像 |
| `--fnm-dir` | `FNM_DIR` | 平台的資料目錄 | 版本裝在哪裡。實際位置用 `echo $FNM_DIR` 看，`fnm env` 會把它 export 出來 |

參數和環境變數擇一即可。習慣把設定集中在環境變數的，可以寫成 `export FNM_VERSION_FILE_STRATEGY=recursive`，放在 eval 那一行之前。

### 指令補完

```bash
# zsh：輸出補完腳本，放到 $fpath 裡的某個目錄
fnm completions --shell zsh > ~/.zfunc/_fnm
```

`~/.zfunc` 只是範例，要先建立並加進 `fpath`（`fpath=(~/.zfunc $fpath)`，寫在 `compinit` 之前）。bash、fish、PowerShell 把 `--shell` 換掉即可。

---

## 常用指令

```bash
fnm list-remote --lts          # 遠端有哪些 LTS 版本
fnm list-remote --filter=22    # 只看 22.x

fnm install 22                 # 裝 22.x 的最新版
fnm install --lts              # 裝最新的 LTS
fnm install                    # 不帶版本：讀目前目錄的版本檔

fnm list                       # 已安裝的版本與別名（也可以寫 fnm ls）
fnm use 22                     # 這個 shell 切到 22
fnm current                    # 目前用哪一版

fnm default 22                 # 新開的 shell 預設用 22
fnm default                    # 印出目前的預設版本

fnm exec --using=20 npm test   # 用 20 跑一個指令，不切換目前的 shell
fnm uninstall 20.18.0          # 移除某個版本
```

- **第一個裝的版本會自動成為 default**，之後要換再用 `fnm default`
- `fnm use 22` 只影響目前這個終端機；想讓新開的終端機也用 22，要設 `fnm default`
- 每個 Node 版本有自己的全域 `node_modules`，`npm install -g` 裝的東西換版本就看不到了，這點和 nvm 一樣

### 版本檔寫什麼

fnm 依序看 `.nvmrc`、`.node-version`，兩個都沒有才看 `package.json` 的 `engines.node`。內容寫主版號（`22`）、完整版本（`v22.11.0`）或 LTS 別名（`lts/*`、`lts/jod`）都可以。

```bash
# 專案根目錄
echo "22" > .nvmrc
```

nvm 自己定義的別名，例如 `node`、`stable`，換成明確的版本號比較保險，fnm、CI 的 `actions/setup-node` 和同事的 nvm 都讀得懂。

---

## 從 nvm 搬到 fnm

### 指令對照

| 要做的事 | nvm | fnm |
|---|---|---|
| 裝指定版本 | `nvm install 22` | `fnm install 22` |
| 裝最新 LTS | `nvm install --lts` | `fnm install --lts` |
| 裝最新版 | `nvm install node` | `fnm install --latest` |
| 依版本檔安裝 | `nvm install` | `fnm install` |
| 切換版本 | `nvm use 22` | `fnm use 22` |
| 已安裝清單 | `nvm ls` | `fnm list` |
| 遠端清單 | `nvm ls-remote --lts` | `fnm list-remote --lts` |
| 目前版本 | `nvm current` | `fnm current` |
| 預設版本 | `nvm alias default 22` | `fnm default 22` |
| 自訂別名 | `nvm alias legacy 18.20.4` | `fnm alias 18.20.4 legacy`（**參數順序相反**） |
| 刪除別名 | `nvm unalias legacy` | `fnm unalias legacy` |
| 用某版本跑指令 | `nvm exec 20 npm test` | `fnm exec --using=20 npm test` |
| 移除版本 | `nvm uninstall 18.20.4` | `fnm uninstall 18.20.4` |
| 改用系統的 node | `nvm use system` | `fnm use system` |
| 換版本時帶走全域套件 | `nvm install 22 --reinstall-packages-from=20` | 沒有對應，要自己重裝（見下方步驟 5） |

### 行為不一樣的地方

| | nvm | fnm |
|---|---|---|
| `cd` 自動切換 | 預設沒有，要自己在 `.zshrc` 貼 README 裡的 `load-nvmrc` hook | `--use-on-cd` 一個參數 |
| 往上層找 `.nvmrc` | 會 | 預設不會，要設 `--version-file-strategy=recursive` |
| 讀 `package.json` 的 `engines.node` | 不會 | 會（1.38.0 起預設開啟） |
| 版本沒裝時 | `nvm use` 報錯 | 在終端機問你要不要裝；`fnm use --install-if-missing` 直接裝 |
| 離開專案目錄 | 看 hook 怎麼寫，README 的範例會切回 default | `local` 模式只在目錄裡有版本檔時才切換，停在上一個專案的版本；`recursive` 模式每次 `cd` 都會重新判斷 |

最後一點在 `local` 模式最容易被嚇到：從 Node 20 的專案 `cd ~`，`node -v` 還是 20。這是預期行為，不是設定壞了。

### 搬家步驟

**1. 盤點 nvm 上的東西**（這時 nvm 還能用）

```bash
ls ~/.nvm/versions/node       # 裝了哪些版本
nvm alias default             # 預設版本

# 每個還要用的版本各匯出一次全域套件清單（只留名稱，排除 npm 和 corepack）
nvm use 22
npm ls -g --depth=0 --json \
  | jq -r '.dependencies | keys[] | select(. != "npm" and . != "corepack")' \
  > ~/npm-globals-22.txt
```

`jq` 的用法見 [jq — 命令列 JSON 處理](/post/cli/jq/)。清單只有套件名稱，重裝時會拿到最新版；需要固定版本就自己在名稱後面補 `@版本`。

**2. 停用 nvm**

把 shell 設定檔裡 nvm 相關的幾行註解掉。先找出它們在哪：

```bash
grep -n -i nvm ~/.zshrc ~/.zprofile ~/.bashrc ~/.bash_profile ~/.profile 2>/dev/null
```

通常會找到這幾種：

- nvm 安裝腳本加的 `export NVM_DIR=...` 和 `source "$NVM_DIR/nvm.sh"` 那兩、三行
- 自己貼的 `load-nvmrc` 函式和 `add-zsh-hook chpwd load-nvmrc`
- oh-my-zsh 的 `plugins=(... nvm ...)`，或 `zsh-nvm` 這類外掛
- 用 Homebrew 裝的 nvm，載入的是 `$(brew --prefix nvm)/nvm.sh`

先註解、不要刪，搬完確認沒問題再清掉。

**3. 安裝並設定 fnm**

照前面的「安裝」和「設定 shell」做完，**開一個新的終端機**，確認 `node` 已經不是從 `~/.nvm` 來的：

```bash
type nvm      # 應該是 not found
which node    # 還沒裝任何版本前，這裡是空的或指向系統的 node
```

**4. 重裝版本、設定 default**

只裝還會用到的主版號就好，每個主版號會拿到最新的 patch：

```bash
fnm install 22
fnm install 20
fnm default 22
```

要完全照搬 nvm 上的每個版本，也可以用迴圈：

```bash
for dir in ~/.nvm/versions/node/*/; do
  fnm install "$(basename "$dir")"
done
```

兩種的取捨：照主版號裝，順便把 patch 升到最新，安全修補一起到位；照搬確切版本，行為和原本完全一樣，但舊的 patch 也一起搬過來了。專案真正要用哪一版，本來就該由 `.nvmrc` 決定，所以我選前者。

**5. 重裝全域套件**

```bash
fnm use 22
xargs npm install -g < ~/npm-globals-22.txt
```

清單是空的就跳過這步。`xargs` 的行為見 [xargs](/post/cli/xargs/)。

**6. 驗證**

```bash
which node        # 路徑裡有 fnm_multishells，代表走的是 fnm 的連結
node -v
cd <某個有 .nvmrc 的專案> && node -v   # 應該自動切到 .nvmrc 的版本
```

**7. 移除 nvm**

用了一陣子確定沒問題，再把 nvm 清掉：刪掉第 2 步註解的那幾行，然後刪除 nvm 的目錄。

```bash
# 用安裝腳本裝的
rm -rf ~/.nvm

# 用 Homebrew 裝的
brew uninstall nvm
```

---

## 踩坑

### `which node` 還是指到 `~/.nvm`

shell 設定檔還有 nvm 的殘留，或是 oh-my-zsh 的 nvm 外掛還開著。回到搬家步驟 2 再 grep 一次，記得 `.zprofile`、`.profile` 這些登入時才讀的檔案也要看。

### IDE、GUI 程式找不到 node

fnm 的連結是**每個 shell 各一條**，而且是在 shell 啟動時才建立；IntelliJ、VS Code 這類從 Dock 或 Finder 開的程式不一定讀到 `.zshrc`，也不該指向某條 shell 的連結。要設定 Node 路徑時，用 default 別名的位置，它會跟著 `fnm default` 走：

```bash
echo "$FNM_DIR/aliases/default/bin/node"
```

### cron、launchd 或非互動的 script

這些環境不讀 `.zshrc`，`PATH` 也很短。直接用 `fnm exec` 指定版本，fnm 寫絕對路徑（用 `which fnm` 查）：

```bash
/opt/homebrew/bin/fnm exec --using=22 node /path/to/job.js
```

### `fnm use` 說環境變數沒設定

代表目前這個 shell 沒有 eval 過 `fnm env`：設定檔沒加那一行、加錯檔案（例如 bash 寫進 `.zshrc`），或改完沒開新的終端機。

---

## 參考資料

- [fnm README](https://github.com/Schniz/fnm)：安裝方式與各 shell 的設定
- [fnm configuration](https://github.com/Schniz/fnm/blob/master/docs/configuration.md)：`--use-on-cd`、`--version-file-strategy` 等參數說明
- [fnm commands](https://github.com/Schniz/fnm/blob/master/docs/commands.md)：每個指令的完整參數
- [fnm CHANGELOG](https://github.com/Schniz/fnm/blob/master/CHANGELOG.md)：`--resolve-engines` 在 1.38.0 改為預設開啟
- [nvm README](https://github.com/nvm-sh/nvm)：`.nvmrc` 與 `load-nvmrc` hook 的寫法
