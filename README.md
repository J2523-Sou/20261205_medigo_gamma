# Medigo video capture

スマートフォンのブラウザで動画を撮影・選択し、設定したイベント時刻と一緒にサーバーへ保存するアプリです。管理者が設定した記録区間の開始・終了に合わせて動画を切り出し、イベント時刻を区間開始からの秒数に補正して JSON に保存します。初期イベント設定は縫合練習用です。

## 使い方

1. HTTPSでアプリを開き、ユーザー名とパスワードでログインします。
2. ブラウザで撮影するか、保存済みの動画を選択します。
3. 記録タイトル、区間開始・終了とイベント時刻を設定して送信します。
4. 保存済み記録を1件選ぶと結果を見返せます。2件選んで「比較」を押すと、専用ページで動画とイベント間隔の順序・時間を並べて確認できます。

## 起動

すぐ起動したい場合は [`LOCAL_SETUP.md`](LOCAL_SETUP.md)、詳しい説明は [`docs/LOCAL_DEVELOPMENT.md`](docs/LOCAL_DEVELOPMENT.md) を参照してください。

```sh
test -f .env || cp .env.example .env
```

`.env` に初期管理者パスワードを設定してから起動してください。エディタがない場合は、次のコマンドでパスワードを非表示入力できます（12文字以上）。

```sh
python3 -c 'from getpass import getpass; from pathlib import Path; import json; p=Path(".env"); lines=p.read_text().splitlines(); pw=getpass("初期管理者パスワード: "); assert len(pw)>=12, "12文字以上にしてください"; p.write_text("\n".join(["APP_PASSWORD="+json.dumps(pw) if line.startswith("APP_PASSWORD=") else line for line in lines])+"\n"); p.chmod(0o600)'
npm install --omit=dev
npm start
```

初回起動時にユーザー名 `admin` の管理者アカウントを作成し、`APP_PASSWORD` をその初期パスワードとして使います。アカウント情報は `UPLOAD_DIR/users.json` にパスワードハッシュで保存され、2回目以降は `.env` の `APP_PASSWORD` を変更しても既存パスワードは変わりません。管理者はログイン後の「ユーザー管理」から一般ユーザーを作成できます。一般ユーザーは自分の動画記録だけを閲覧でき、管理者は全員の記録を閲覧できます。`npm start` は Node.js 20.6 以降の `.env` 読み込み機能を使います。

`UPLOAD_DIR` 配下に切り出し動画と `flags.json` を保存します。元動画は処理後に削除します。HTTPS経由で公開してください。

## デプロイ

`main` への push で GitHub Actions が self-hosted Linux runner を使い `/workspace` 直下へファイルを同期し、Node.js依存関係をインストールします。

## 変位推定の研究用パイプライン

模擬組織の画像変位を扱う実験用コードは [`suturing_motion/README.md`](suturing_motion/README.md) を参照してください。取得元・権利条件を記録し、明示承認済みデータのみ取得する構成です。

夜間の自律開発で行う UI/UX 改善と手動イベント記録の学習対応、その手順・データ保護・完了条件は [`docs/OVERNIGHT_DEVELOPMENT_PLAN.md`](docs/OVERNIGHT_DEVELOPMENT_PLAN.md) を参照してください。リポジトリ共通の自律開発方針は [`AGENTS.md`](AGENTS.md) にあります。

イベント認識を模擬組織/持針器/針/糸の検出と接触推定に切り替える計画は [`docs/CONTACT_DETECTION_PLAN.md`](docs/CONTACT_DETECTION_PLAN.md) を参照してください。
