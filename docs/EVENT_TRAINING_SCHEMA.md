# 手動イベント記録の学習データ仕様

## 目的

この仕様は、アプリで人が記録したイベント時刻を、将来のイベント検出研究で扱うためのローカル・オフライン形式を定めます。`suturing_motion/pipeline.py` の画像ペアから画素変位を推定する課題とは別です。どちらのモデルも本番アプリでは使いません。

## 記録の適格条件

`UPLOAD_DIR/records/<record-id>/flags.json` と `video.mp4` の組を入力とします。旧記録に同意を遡及して付けません。学習候補にはすべて次を要求します。

- `training_consent.opted_in=true`、`consented_at`、`consent_version` がある。
- `annotation_review.status=complete`、記録者本人の ID、`reviewed_at`、全クリップ `[0, duration_s]` の確認範囲がある。
- `independent_event_review` に本人と異なる確認者、日時、全クリップの確認範囲、記録済みイベントの照合結果がある。
- 対象ラベルは `1`〜`5`、`R`、`E`。`STITCH_START` / `STITCH_END` は境界であり学習ラベルではない。
- イベント時刻は保存されたトリミング後動画 `video.mp4` の先頭からの秒数。クライアント申告 FPS からフレーム番号を逆算しない。

記録者の全編確認だけでは独立した不在ラベルになりません。独立確認者がイベント種ごとの不在を明示したクラスだけ、全クリップを負例に使えます。完全確認または独立確認の範囲が不明な旧データは除外します。
イベント発生記録が一件もないクラスは、`verified_absent_events` に明記されない限り全時刻を unknown とし、負例時間にも数えません。発生記録があるクラスについてのみ、独立確認者が全イベント列を照合した記録のイベント時刻±0.25秒外をクラス負例として扱います。

## 同意、撤回、出力

学習同意は初期値オフで任意です。同意を撤回した記録は次回の export から除外されます。既存のローカル dataset/model が撤回済み記録を含む場合、使用前に `audit-withdrawals` を実行し、検出時は無効化して再生成します。

生アカウント ID、ユーザー名、記録 ID、元動画名、SHA-256 は出力しません。ローカル処理で同一/近似動画を検出し、安定 HMAC 仮名によって人・動画グループを train/validation/test 間で分離します。HMAC 秘密値 `MEDIGO_PSEUDONYM_SECRET` は32文字以上とし、データセットやモデルとは別に保管してください。仮名とフレーム画像も再識別可能性を持つ機微データとして、アクセス制限された端末だけで保管します。

## CLI

```sh
export MEDIGO_PSEUDONYM_SECRET='32文字以上の端末外へ出さない秘密値'
python3 suturing_motion/event_training.py inspect --records-dir "$UPLOAD_DIR/records"
python3 suturing_motion/event_training.py export --records-dir "$UPLOAD_DIR/records"
python3 suturing_motion/event_training.py train-events --dataset suturing_motion/data/events/<export-id> --exploratory
python3 suturing_motion/event_training.py audit-withdrawals --dataset <dataset-or-model-run> --records-dir "$UPLOAD_DIR/records"
```

`inspect` / `export` は、同意と二段階レビューの条件を通過した動画だけを開きます。export は5 Hz、128×128 RGBフレーム、固定時刻近傍のマルチラベル分類用 manifest、データ来歴台帳を作ります。出力は mode `0700` のディレクトリと `0600` のファイルに制限します。train/validation/test は人単位かつ近似重複動画を同じ group にまとめます。

現行 CLI の学習器は探索用のフレーム分類ベースラインです。validation の masked BCE はフレーム分類損失で、イベント時刻の検出指標ではありません。固定許容幅での一対一イベント照合、誤検出/分、時刻誤差の評価が未実装のため、データ量ゲートが満たされてもイベント検出の性能評価適格とは表示せず、学習には `--exploratory` が必須です。モデルを本番へ自動接続しません。

```text
陽性サンプル: イベント時刻の ±0.1 秒以内
曖昧として除外: 0.1 秒超〜0.25 秒以内
負例: 0.25 秒より外側、独立レビューで全編確認済みの記録のみ
```

撤回台帳の監査は、該当する `flags.json` が利用可能な元環境で行います。元記録が消失/不在の場合も撤回または照合不能として dataset/model の利用を止めます。
