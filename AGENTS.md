# FightLog の開発と対戦相談

- 開発版はこのフォルダで `node server.mjs` を実行します。配布版の起動手順は [配布用README](distribution/README.md) にあります。
- 対戦相談を依頼されたら `node scripts/review.mjs current` で開いている場面を確認します。必要な範囲に絞り、映像で確認できた事実と推測を区別します。
- 録画や相談記録をテストに使わず、外部に送らないでください。変更後は `node --test "test/*.test.mjs"` で確認します。
- 配布対象の追加時は `scripts/package.mjs` の一覧を更新し、`node scripts/package.mjs` で配布用フォルダを作成します。
- 技データの出典とライセンスは [THIRD_PARTY.md](THIRD_PARTY.md) を参照してください。
