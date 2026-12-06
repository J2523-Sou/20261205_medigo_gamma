# ローカル起動ガイド

## 1. 準備

必要なのは **Node.js 20.6以降** と **npm** です。リポジトリ直下で実行します。

```sh
test -f .env || cp .env.example .env
```

`.env` がすでにある場合はそのまま使います。初回起動用の管理者パスワードを設定します。エディタがない場合は、次のコマンドで入力できます（12文字以上、入力中は表示されません）。

```sh
python3 -c 'from getpass import getpass; from pathlib import Path; import json; p=Path(".env"); lines=p.read_text().splitlines(); pw=getpass("初期adminパスワード: "); assert len(pw)>=12, "12文字以上にしてください"; lines=["APP_PASSWORD="+json.dumps(pw) if line.startswith("APP_PASSWORD=") else line for line in lines]; p.write_text("\n".join(lines)+"\n"); p.chmod(0o600)'
```

## 2. 起動してログイン

```sh
npm install --omit=dev
npm start
```

ブラウザで <http://localhost:3000> を開き、ユーザー名 `admin` と設定したパスワードでログインします。撮影機能は `localhost` または HTTPS で使えます。

## 3. イベントを設定・追加

管理者でログインし、「ユーザー管理」→「イベント名・記録区間名」を開きます。イベント数は **1〜20件** に変更でき、各イベントの名前・任意の説明、区間開始・終了の表示名を設定して保存できます。初期イベントと区間名は縫合練習用ですが、名称や数を用途に合わせて変更できます。次の記録からボタン、結果、保存動画の字幕に反映されます。

標準の `1`〜`5`、`R`（持ち直し）、`E`（刺し直し）は学習データとの互換性のため固定コードです。8件目以降の追加イベントも記録できますが、現在の学習器は標準7クラスのみを扱います。標準コードの名前を変えた記録や、標準コードを含まない設定の記録は、ラベルの意味が混ざらないよう現行の学習器から除外されます。

## 4. 保存場所と停止

動画・ユーザー情報・イベント設定は `UPLOAD_DIR` に保存されます。既定値は `./uploads` です。設定ファイルは `uploads/event-settings.json`、アカウントは `uploads/users.json` です。動画記録をバックアップする場合は `uploads` フォルダーを保護してください。

サーバーを止めるときは、起動したターミナルで **Ctrl+C** を押します。`.env` の変更後も、再起動してください。

## 起動しないとき

- `APP_PASSWORD must be set`: `.env` の `APP_PASSWORD` を設定してください。
- ポート使用中: `.env` に `PORT=3001` を設定して再起動してください。
- モジュールがない: `npm install --omit=dev` を実行してください。
- `admin` でログインできない: `uploads/users.json` が既にある環境では、初期パスワードではなく、現在登録されている admin のパスワードを使います。

より詳しい説明は [`docs/LOCAL_DEVELOPMENT.md`](docs/LOCAL_DEVELOPMENT.md) を参照してください。
