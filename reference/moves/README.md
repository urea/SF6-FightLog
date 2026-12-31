# 技とフレームを調べる

FightLog のルートから実行する。**検索中の通信はない。** 録画・履歴・相談記録や私用の攻略記事は参照しない。Codexを入れていないPCでもNode.jsで使える。結果はJSON。

```powershell
node scripts/moves.mjs 本田 中足 --recorded 2026-12-21
node scripts/moves.mjs 本田 立ち中P
node scripts/moves.mjs 本田 ラッシュ大P
node scripts/moves.mjs 本田 OD頭突き
node scripts/moves.mjs ケン 迅雷
node scripts/moves.mjs ケン 迅雷下段
node scripts/moves.mjs 本田 --category normal --startup-max 5
node scripts/moves.mjs リュウ 236HP
node scripts/moves.mjs --list
node scripts/moves.mjs --coverage
node scripts/moves.mjs --versions
```

- キャラ名は日本語、英語、内部IDに対応。`--list` に最大HP、キャラごとの収録行数と出典を表示する。技名は通称、日本語名、英語名、テンキー表記を使用できる。`--limit` の既定値は25件。`matched` は該当総数、`truncated` は省略の有無。
- `ケン 迅雷` は強度別の初段・OD・派生の計13行。`疾風迅雷脚` は別に検索する。`中迅雷` と `迅雷下段` は別の条件。派生を出したか、遅らせたかは映像と照合する。単発ガード時の硬直差で派生への割り込みを決めない。
- `本田 中足` は初回収録値で通常ヒット +6F、パニカン +10F、`本田 立ち中P` は発生10F。パニカンならフレーム上は候補になる。先端で中Pが届くかは録画とトレモで確認する。`--startup-max` は発生の絞り込みのみ。届く距離、先行入力、持続当て、無敵、溜めの成立は判定しない。
- `startup / active / recovery` は発生・持続・硬直。`onHit / onBlock / onPunishCounter` はそれぞれヒット・ガード・パニカン時の硬直差。ラッシュからの技は `afterDriveRush` を見る。`driveRushCancel` とは分ける。通常カウンター、バーンアウト時の値は未収録。`null` は不明または非該当。無敵やキャンセルの欄が空のときも不可と断定しない。
- `damage` に多段技の1ヒット分しか入らない場合がある。`damageText`、`dmgScaling` と録画のHP変化を照合する。同じ入力でも強化、溜め、CAなどで複数行ある。`SA3` 検索はCAを除外。`CA` は英語名で明示された行のみ。入力が複数候補を返したら `en` も参照する。

## 収録範囲と精度

2026年12月28日確認。[SF6 Senseiのデータ](https://github.com/RyoSogawa/sf6-sensei/tree/1b617eec3b2d5db39ca31e3e71f6da15b8a5dd9b/packages/data/src)を同一コミットで取得。2026年12月6日生成の32キャラ、2,442行。キャラと入力の組は2,262種類。同じ入力の別条件を保持し、挑発や移動も含む。行数は技の種類数や認識成功数を示さない。

[本編の18人](https://store.steampowered.com/app/1364780/Street_Fighter_6/)と[Year 1・2の8人](https://store-jp.nintendo.com/item/software/D70070000027362)、[Year 3の4人](https://store.steampowered.com/app/3410460/Street_Fighter_6__Year_3_Character_Pass/)、[Year 4](https://store.steampowered.com/app/4412680/Street_Fighter_6_Year_4_Character_Pass)のヤスミン・[アルジュン](https://store.steampowered.com/news/posts/?enddate=1788833171&feed=steam_community_announcements)までに対応。後続のティファ・ボシュはこの版には含まれない。全キャラの全条件をゲーム実機で照合したものではない。

| 初回収録で確認した項目 | 結果 |
|---|---|
| キャラごとの元資料の取得日（UTC） | 8月19日 1,451行、10月16日 63行、11月1日 782行、12月6日 146行 |
| 日本語名 | 2,083行。空欄359行では英名または入力で検索できる |
| 発生・ガード差・ダメージ | 未記載または非該当が順に32行、542行、325行 |
| SAレベル | SAカテゴリ199行のうち162行に入力対応あり。変化版・追撃・空中版など37行は保留 |
| 対応パッチ | 全行で `gameVersion` が不明。たとえば本田の数値は8月19日取得。12月の調整に対応するかは不明 |
| モダン・クラシック | 元資料の `input.official` は全行空欄。操作別の技の可否、アシストルート、簡易入力の補正は網羅されていない |

[カプコンの公式マニュアル](https://game.capcom.com/manual/SF6/ja/steam/page/6/1)ではモダンとクラシックの操作体系を分けている。テンキー＋P/Kの表記をそのままモダンの入力と解釈しない。[モダン本田](https://kamigame.jp/streetfighter6/page/340522048633735122.html)と[クラシック本田](https://kamigame.jp/streetfighter6/page/345071339649895161.html)の通常技資料を比較し、相談で使う4技だけ2025年7月時点の呼称を `modernGuide202507` で併記した。中足はしゃがみ中、しゃがみ中Pはアシスト中と呼び分ける。現行版で使える入力や数値が結論に影響するときはゲーム内のコマンドリスト、公式フレーム表や該当する調整告知を優先する。

`searchTerms` は検索用の別名で、配布データの日本語名と区別している。[ケンの派生](https://kamigame.jp/streetfighter6/page/335449261720221106.html)、[本田の必殺技](https://kamigame.jp/streetfighter6/page/340528910900958240.html)、[本田の特殊技](https://kamigame.jp/streetfighter6/page/345497405975721589.html)を照合した。記事本文・画像は同梱しない。

## 手動更新と旧版

```powershell
node scripts/moves-update.mjs --update
node scripts/moves-update.mjs --update --commit 1b617eec3b2d5db39ca31e3e71f6da15b8a5dd9b
node scripts/moves.mjs 本田 中足 --snapshot 1b617ee
```

1行目は最新の公開版、2行目はコミットを指定する更新。いずれかを明示的に実行したときだけGitHubからデータを取得する。公開MCPには接続しない。配布元コードを実行せず、生成一覧を文字列として読み、JSON・TSVの必要な欄を変換する。NOTICEの変更、出典の不一致、既存キャラの欠落、同じ版の内容変更などを検出したら切り替えを中止する。

配布版（ルートに `release.json` がある場合）は同梱の `reference/moves/` を変更せず、手動更新した版と直前の参照版を `personal/moves/snapshots/` に保存する。更新後は `personal/moves/current.txt` の指定を優先し、同梱版と個人版の両方から検索する。同じコミットIDは1件として扱う。開発版の保存先は従来どおり `reference/moves/`。

`--snapshot` に一意な7桁以上のIDを指定するとその検索だけ版を固定する。`--recorded YYYY-MM-DD` は当該キャラで録画日以前に取得された最も新しい値を優先する。取得日（UTC）を日単位で比べるため、同日内の変更や正確なゲームの調整版は判別できない。録画後に取得された値しかない場合は警告を出す。

開発環境では `node --test test/moves.test.mjs` で検索と更新処理を検証できる。単体配布版にテストファイルは含めない。

## データの出典と再配布

- 原資料は [SuperCombo Wiki contributors — Street Fighter 6](https://wiki.supercombo.gg/w/Street_Fighter_6)。各キャラの元ページは `source.url` に保持。SF6 Sensei contributors がWikiを構造化し、日本語名や通称を追加。[配布元のNOTICE](https://github.com/RyoSogawa/sf6-sensei/blob/1b617eec3b2d5db39ca31e3e71f6da15b8a5dd9b/NOTICE)を[原文](SF6-Sensei-NOTICE.txt)でも保存。
- FightLog は項目の抽出、日本語名・通称の結合、SA入力とCA表記の整理、出典のキャラ別集約、空欄の正規化を実施。改変したデータを含む `snapshots/*.json` も **[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.ja)** で提供する。SF6 Senseiのソースコードに適用されるMITとは区別する。
- 同ライセンスは条件付きで商用利用を許容する。配布時には改変データにも同じライセンスを適用し、この説明、NOTICE、出典・版・変更情報とライセンスリンクを保持する。購入者によるデータの利用・再配布を妨げる制限を追加しない。商標や他の権利については別途確認が必要。Street Fighter、キャラクター名、技名等の権利はカプコン等の権利者に帰属する。非公式の資料であり、カプコンによる承認・推奨は受けていない。
