# 第三者の資料とソフトウェア

## 同梱する技・フレームデータ

[SuperCombo Wiki contributors](https://wiki.supercombo.gg/w/Street_Fighter_6) によるデータを [SF6 Sensei contributors が整理した版](https://github.com/RyoSogawa/sf6-sensei/tree/1b617eec3b2d5db39ca31e3e71f6da15b8a5dd9b/packages/data/src)から取得しています。FightLogで項目を抽出し、通称・技名の結合、入力表記・空欄の整理、出典のキャラクター別集約を行いました。

- 対象は `reference/moves/snapshots/*.json` です。初回収録は32キャラ・2,442行です。最新のゲーム調整が反映されているとは限りません。
- [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.ja) で提供します。[出典と変更点](reference/moves/README.md)と[配布元のNOTICE原文](reference/moves/SF6-Sensei-NOTICE.txt)を保持してください。改変したデータの再配布にも同じ条件が適用されます。
- NOTICE中のソースコードの説明はSF6 Senseiのものです。

## 初回セットアップで取得するツール

配布EXE・ZIPに以下の実行環境は同梱していません。取得元と照合するハッシュ値は各スクリプトにあります。各ソフトウェアにはそれぞれの配布元が示す利用条件が適用されます。

| 用途 | 取得処理 |
| --- | --- |
| Node.js でPC内のサーバーを起動 | [node.ps1](distribution/setup/node.ps1) |
| FFmpeg・ffprobe で動画を取り込み、区間を書き出す | [media.ps1](distribution/setup/media.ps1) |
| Python・NumPy・OpenCV で映像を解析 | [python.ps1](distribution/setup/python.ps1) |
| 専用のポータブル版 OBS Studio で録画 | [setup-obs.mjs](scripts/setup-obs.mjs) |

使用中のフォルダをそのまま配布すると、外部ツールに加え、録画、相談記録、個人設定や認証情報が混ざります。新しい配布物はソースから作成してください。

『ストリートファイター6』、キャラクター名、技名等の権利は各権利者に帰属します。FightLogは非公式ツールです。
