# Live2D物理演算移植ツール — Live2dPhysicMerge

Live2D Cubism の `.physics3.json`（物理演算設定）を、別のモデルへ移植するためのブラウザツールです。
HTML / CSS / JavaScript だけで動作し、インストール不要（PWA 対応）。

バージョン: 0.1.0-alpha.1

## 機能

- ソースモデルの `.physics3.json` を読み込み、グループ（振り子設定）の一覧を表示
- ターゲットモデルの `.physics3.json` を複数読み込み、選んだグループを一括で移植
- グループ名の検索、メタデータ表示（グループ数／入力数／出力数／振り子数）
- 移植時の重複チェック（同名グループはスキップして通知）
- 書き出し: 1 ファイルなら JSON、複数ファイルなら ZIP（ファイル名に `merge_` 接頭辞）
- Python（pywebview）ラッパー経由で開いた場合、ネイティブの保存ダイアログで保存

## 使い方

1. `index.html` をブラウザで開く
2. **ソース** に移植元の `.physics3.json` をドロップ
3. **ターゲット** に移植先の `.physics3.json` をドロップ（複数可）
4. 移植したいグループを選択 → **移植実行**
5. **物理設定を書き出し** → 保存

元のファイルは変更されません。書き出しファイル名には `merge_` が付きます。
`取り消し` で直前の移植を元に戻せます。

### パラメーター参照チェック（任意）

ターゲットのドロップ枠には `.physics3.json` に加えて、移植先モデルの `.cdi3.json` を一緒にドロップできます。
読み込むと、移植する物理設定の `Source.Id`（例: `ParamEyeROpen`）が移植先に存在するか照合し、
無いものがあれば一覧に「参照不足」と出ます（移植時にも警告）。

### ローカルサーバーで開く（Windows）

`run_as_pwa.bat` を実行すると `python -m http.server 8080` が起動し、ブラウザで開きます。
Chrome ならアドレスバーの「インストール」アイコンから PWA として追加できます。

## ファイル構成

| ファイル | 説明 |
|---|---|
| `index.html` / `style.css` / `app.js` | アプリ本体 |
| `manifest.json` / `sw.js` | PWA（オフラインキャッシュ） |
| `icon.png` / `icon-192.png` / `icon-512.png` | アイコン |
| `run_as_pwa.bat` | ローカルサーバー起動（Windows） |

## 同梱ライブラリ

- [lucide](https://lucide.dev/) v1.7.0 — ISC License
- [JSZip](https://stuk.github.io/jszip/) v3.10.1 — MIT License（または GPLv3 のデュアルライセンス、MIT を選択）
- [FileSaver.js](https://github.com/eligrey/FileSaver.js) — MIT License

## ライセンス

[MIT](LICENSE)

Live2D および Live2D Cubism は Live2D, Inc. の商標です。本ツールは Live2D 社とは関係のない非公式ツールです。
