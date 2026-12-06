# Suturing motion research

模擬組織の画像上の変位を推定する実験用ワークスペースです。ここでは、取得条件を確認した動画だけを登録し、出所と許諾情報を保持したうえでデータを管理します。

## 方針

- 公開されていることだけを根拠に動画を一括ダウンロードしません。各配布元の利用規約・ライセンス・研究利用条件を確認します。
- `sources.json` に権利確認済みの直接配布 URL を登録した場合だけ取得できます。YouTube 等の動画プラットフォーム URL、ログインが必要な URL、許諾情報が不足した登録は拒否します。
- 元データは `data/raw/<source_id>/` に保存し、SHA-256 と取得時刻を `data/manifest.jsonl` に記録します。再配布条件に反する共有はしません。
- まず画像座標上の変位（pixel単位）を対象にします。mm単位の変位にはカメラ校正と実寸の基準が必要です。

## セットアップ

Python 3.10 以降を想定します。PyTorch と OpenCV が利用可能なら追加インストール不要です。

```sh
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## データ取得

`sources.example.json` を `sources.json` にコピーし、各データセットの公式配布ページを確認した後、権利情報と許可された直接ダウンロード URL を記入します。承認者と承認日を記録してください。

```sh
cp sources.example.json sources.json
python3 pipeline.py validate-sources
python3 pipeline.py fetch
```

処理は登録済みの直接リンクだけに限定し、許諾が未確認の登録は停止します。大きなデータセットは公式手順に従って別途取得し、その出所・ライセンス・チェックサムを `data/manifest.jsonl` に記録してください。

## 動画からフレームへの変換

```sh
python3 pipeline.py extract --source <source_id> --stride 5
```

各フレームを `data/frames/<source_id>/` に出力します。動画自体のダウンロードや変換が許諾条件に沿うことを確認してください。

## 学習データ形式

教師あり学習用には `data/pairs/` に NumPy の `.npz` ファイルを置きます。各ファイルは `image0`, `image1`（H×W×3、uint8 RGB）と `flow`（H×W×2、float32 pixel displacement）を含みます。学習・評価の分割は動画または実験単位で分け、同一動画の隣接フレームが両方へ混ざらないようにします。

```sh
python3 pipeline.py train --epochs 20
```

学習済み重みは `runs/` に保存します。モデルは小さな encoder-decoder の変位推定ベースラインです。評価指標は平均端点誤差（EPE）。このモデルは研究用で、臨床使用を想定していません。

### 100件の初期学習

実動画ではないことを明確にしたうえで、既知の滑らかな局所変位を持つ模擬組織画像ペアを100件作るコマンドを用意しています。80件を学習、20件を検証に分けます。

```sh
python3 pipeline.py make-synthetic --count 100
python3 pipeline.py train --epochs 20 --batch-size 4
```

この合成データでの検証値は実動画への性能を示しません。実動画への適用前に、計測した模擬組織の変位ラベルが必要です。

### 公開データ候補

AIxSuture は模擬環境の縫合動画314本を公開していますが、Zenodo上のファイルは合計約102 GBで、ライセンスは CC BY-NC-ND 4.0 です。縫合技能評価用で、組織変位の正解ラベルは説明されていません。実動画を追加するときは、目的との適合性とライセンス条件を確認し、派生物を共有しない条件を含めて扱います。

### 縫合イベントのラベル

手技イベントの時刻ラベルは `annotations/` に JSON で保存します。動画本体は `data/raw/` に置き、取得元・ライセンス・SHA-256 は `data/manifest.jsonl` に記録します。現在追加済みの2本は CC BY 4.0 の公開動画です。JSONは暫定ラベルで、学習用の確定データではありません。ラベルのないイベントは映像から境界を確認できないものとして空欄にしています。

- `annotations/modified-looping-technique.annotations.draft.json`: Mendeley Data のループ手技。現時点でイベント境界を確定できず、イベントは未記録。
- `annotations/efficient-knot.annotations.draft.json`: Efficient Knot。イベント2〜4を暫定記録。イベント5は境界を確認できず未記録。

このイベントデータは、現行 `pipeline.py train` の画像変位モデル用 `.npz` と形式・目的が異なります。イベント検出の学習は、動画単位で分割する専用分類器と十分なラベル付き動画が揃ってから行います。

アプリの手動記録形式と旧フレーム分類ベースラインは [`../docs/EVENT_TRAINING_SCHEMA.md`](../docs/EVENT_TRAINING_SCHEMA.md) と `event_training.py` を参照してください。イベント時刻の評価を含む主経路は下記の `contact_training.py` です。どちらもオフライン専用で、本番機能には接続しません。

### 模擬組織・器具・糸の接触推定

ユーザーの要望により、イベント時刻だけを画像分類する方式を主経路にせず、持針器・針・模擬組織・糸の可視領域を別々に学習し、針先/持針器先端と接触状態を別 head で推定する方式へ切り替えています。設計、接触の定義と限界、追加教師データ要件は [`../docs/CONTACT_DETECTION_PLAN.md`](../docs/CONTACT_DETECTION_PLAN.md) を参照してください。

学習用フレームは本人の同意と二段階レビューがある動画からだけ出力します。フレームマスク、糸領域、針先/顎先、4つの接触関係をローカルのブラウザツールでラベルし、別の確認者が各フレームを確認した後に学習できます。元動画のイベント時刻はマスク教師データにはせず、針—組織接触とイベント2の時間評価に使います。

ラベルツールの確認者IDは手入力の仮名で、別人であることをシステムが認証するものではありません。実際に別の確認者が照合したラベルだけを投入してください。ラベル候補はイベント近傍10Hz、その他1Hzの疎なサンプリングです。全動画の誤検出/分はまだ評価しません。

```sh
python3 contact_training.py export --records-dir ./uploads/records --output ./data/contact/export_01
open contact_annotator.html
# contact_tasks.jsonl と images/ を選び、独立確認済み labels.jsonl を保存
python3 contact_training.py train --dataset ./data/contact/export_01 --labels /path/to/contact_labels.jsonl --records-dir ./uploads/records
```

初期データ量ゲート未達で学習器の動作確認だけ行う場合は `train` に `--exploratory` を付けます。その成果は検出性能を示しません。接触は単眼2Dの「接触推定」であり、実接触の証明や臨床判断には使いません。本番アプリには自動接続しません。

## ディレクトリ

- `sources.example.json`: 取得元登録のひな型
- `pipeline.py`: 権利条件検証、取得、フレーム抽出、学習の CLI
- `model.py`: PyTorch のフローベースライン
- `data/`: 取得データ（Git管理対象外）
- `runs/`: 学習出力（Git管理対象外）
