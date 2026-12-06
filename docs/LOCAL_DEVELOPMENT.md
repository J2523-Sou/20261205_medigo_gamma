# ローカルでの起動手順

## 必要なもの

- Node.js 20.6 以降（Node.js 24 推奨）
- npm
- 動画の切り出しには `ffmpeg-static` が使われます。依存関係のインストール時に npm が取得します。

## 初回設定と起動

リポジトリのルートで次を実行します。

```sh
test -f .env || cp .env.example .env
```

`.env` を開けるエディタがない場合は、次のコマンドで初期管理者パスワードを設定できます。入力値は画面に表示されず、12文字以上が必要です。

```sh
python3 -c 'from getpass import getpass; from pathlib import Path; import json; p=Path(".env"); lines=p.read_text().splitlines(); pw=getpass("初期管理者パスワード: "); assert len(pw)>=12, "12文字以上にしてください"; p.write_text("\n".join(["APP_PASSWORD="+json.dumps(pw) if line.startswith("APP_PASSWORD=") else line for line in lines])+"\n"); p.chmod(0o600)'
```

依存関係を入れて起動します。

```sh
npm install --omit=dev
npm start
```

ブラウザで `http://localhost:3000` を開き、ユーザー名 `admin` と設定したパスワードでログインします。カメラ撮影はブラウザのセキュリティ制限により localhost または HTTPS で利用してください。

## イベント設定

管理者でログインすると「ユーザー管理」内にイベント設定が表示されます。イベント数（1〜20）、各イベント名・任意の説明、記録区間の開始・終了名を保存できます。初期名は縫合練習用ですが、設定名は任意に変えられます。設定は次回の記録から使われます。保存先は `UPLOAD_DIR/event-settings.json` で、未指定時は `./uploads/event-settings.json` です。

現在のオフライン学習器が扱うイベントコードは `1`〜`5`、`R`、`E` に固定されています。コード `1`〜`5` の名前を変更した記録や、いずれかのコードがない設定で作成した記録は、イベントの意味を取り違えないよう同学習器から除外されます。管理者が設定した追加コードは記録・表示できますが、現行学習器では学習しません。

## 保存データ

`UPLOAD_DIR`（既定値 `./uploads`）にユーザーアカウント、イベント設定、動画と記録 JSON が保存されます。バックアップではこのディレクトリを保護してください。`.env` の `APP_PASSWORD` は初回起動時に admin を作成するために使われます。アカウントファイルが既にある場合、`.env` の値を変えても既存パスワードは変わりません。

別ポートや保存先を使う場合は `.env` に `PORT=3001` や `UPLOAD_DIR=/path/to/data` を設定します。`.env` の値を変えた後はサーバーを再起動してください。

## 停止と困ったとき

起動中のターミナルで `Ctrl+C` を押すと停止します。`npm start` がすぐ終了する場合は、表示されたエラーを確認してください。よくある原因は `.env` の `APP_PASSWORD` 未設定、Node.js が古い、ポート使用中、依存関係の未インストールです。別ターミナルでポートを確認するには次を使えます。

```sh
lsof -nP -iTCP:3000 -sTCP:LISTEN
```

`.env` にパスワードを直接書く場合、クォートや空白を含む値は `.env` の書式に従ってください。設定コマンドを使った場合は JSON 形式にエスケープして保存します。
