# Medigo video capture

スマートフォンのブラウザで縫合動画を撮影・選択し、工程フラグと一緒にサーバーへ保存するアプリです。縫合開始・終了の指定に合わせて動画を切り出し、フラグの時刻を縫合開始からの秒数に補正して JSON に保存します。

## 使い方

1. HTTPSでアプリを開き、パスワードでログインします。
2. ブラウザで撮影するか、保存済みの動画を選択します。
3. 縫合タイトル、縫合開始・終了と工程フラグを設定して送信します。
4. 保存済み記録を1件選ぶと結果を見返せます。2件選んで「比較」を押すと、専用ページで動画とイベント間隔の順序・時間を並べて確認できます。

## 起動

```sh
cp .env.example .env
# .env の APP_PASSWORD を十分に長い値へ変更
npm install --omit=dev
npm start
```

`UPLOAD_DIR` 配下に切り出し動画と `flags.json` を保存します。元動画は処理後に削除します。HTTPS経由で公開してください。

## デプロイ

`main` への push で GitHub Actions が self-hosted Linux runner を使い `/workspace` 直下へファイルを同期し、Node.js依存関係をインストールします。

## 変位推定の研究用パイプライン

模擬組織の画像変位を扱う実験用コードは [`suturing_motion/README.md`](suturing_motion/README.md) を参照してください。取得元・権利条件を記録し、明示承認済みデータのみ取得する構成です。
