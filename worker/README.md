# ZERO-BIT ローカルLLM worker

事務所の GPU サーバー（`zc-llm01`）で動くプログラムです。ZERO-BIT の AIゲートウェイに HTTPS で仕事を取りに行き、同じサーバーの Ollama で動かして、結果を返します（仕様書 7章）。サーバーに外から入る口は作りません。

- 仕事の中身（入力・出力）はメモリの中だけで扱い、ディスクにもログにも書きません。ログに出るのは、仕事の番号・種類・できたか・かかった時間だけです
- Ollama は `http://127.0.0.1:11434` だけを呼びます。モデルは ZERO-BIT で固定したもの（名前と ID）と合うときだけ仕事が来ます
- Ollama の呼び方（`think: false`、`keep_alive: 24h`、`num_ctx: 8192`、`temperature: 0`、話し終わりの印 `stop`、JSON の形）は ZERO-BIT が仕事と一緒に渡します
- 使うのは Node.js 22 以上だけです（ほかに入れるものはありません）

## 置き方（はじめの1回）

サーバーに SSH で入って（`ssh zcadmin@192.168.40.41`）、次を順に打ちます。

1. Node.js を入れて、版を確かめる（22 以上）

   ```sh
   sudo apt install -y nodejs git
   node --version
   ```

2. worker 用のユーザーを作り、リポジトリを置く

   ```sh
   sudo adduser --system --group --no-create-home zbworker
   sudo mkdir -p /opt/zerobit
   sudo git clone --depth 1 https://github.com/ZEROCRAFT13/project-LEIBNIZ01.git /opt/zerobit/repo
   ```

3. ZERO-BIT の「設定」→「ローカルLLM」で、サーバーの名前（`zc-llm01`）を登録して合言葉を出す。本番と検証で別々に登録する

4. 設定ファイルを作る（本番の例。検証は `staging.env`）

   ```sh
   sudo mkdir -p /etc/zerobit-worker
   sudo cp /opt/zerobit/repo/worker/deploy/example.env /etc/zerobit-worker/production.env
   sudo chmod 600 /etc/zerobit-worker/production.env
   sudo nano /etc/zerobit-worker/production.env
   ```

   開いたファイルの2行を書き換える（矢印キーで動き、`=` のうしろを消して入れる）。

   - `ZB_GATEWAY_URL=`：ZERO-BIT をブラウザで開いているときのアドレスの、`https://` から最初の `/` の手前まで（本番は `https://app.…`、検証は `https://stg.…`）
   - `ZB_WORKER_TOKEN=`：ZERO-BIT で出した `zbw_…` の合言葉（SSH の画面へは右クリックで貼れる）

   Ctrl+O → Enter で保存し、Ctrl+X で閉じる。書けたかは、合言葉を画面に出さずに確かめる：

   ```sh
   sudo grep -c '^ZB_WORKER_TOKEN=zbw_' /etc/zerobit-worker/production.env   # 1 と出ればよい
   sudo grep '^ZB_GATEWAY_URL=' /etc/zerobit-worker/production.env
   ```

5. サービスとして動かす

   ```sh
   sudo cp /opt/zerobit/repo/worker/deploy/zerobit-worker@.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now zerobit-worker@production
   journalctl -u zerobit-worker@production -f
   ```

   「モデルが固定されていません」と出たら、ZERO-BIT の「ローカルLLM」で、表示された ID が `ollama list` の ID と同じことを確かめてから「このモデルに固定する」を押す。ログが「仕事を待っています」に変わる。

6. ZERO-BIT で「動作確認の仕事を積む」を押す。ログに「仕事 …（ping）：できた」と出て、画面の結果が「配送（正しい）」になれば完了

## 新しい版にする

```sh
cd /opt/zerobit/repo && sudo git pull
sudo systemctl restart 'zerobit-worker@*'
```

## モデルを替える（例：Muse Glimmer 30B。RTX 3060 ×2 に分けて載せる）

仕入れのメールの読み取りなどを、今の Gemma4 12B より大きいモデルにするときの手順です。ZERO-BIT はモデルの名前と ID を固定しているので、替えたら ZERO-BIT でも固定し直します（2社とも）。

1. サーバーにモデルを入れて、ID を確かめる（18GB ほど。2枚の GPU に分けて載ります）

   ```sh
   ollama pull muse-glimmer:30b
   ollama list | grep muse-glimmer
   ```

2. 設定ファイルのモデルの名前を書き換えて、worker を動かし直す（ある設定ファイルだけが書き換わります）

   ```sh
   sudo sed -i 's/^ZB_MODEL=.*/ZB_MODEL=muse-glimmer:30b/' /etc/zerobit-worker/*.env
   sudo grep '^ZB_MODEL=' /etc/zerobit-worker/*.env
   sudo systemctl restart 'zerobit-worker@*'
   journalctl -u 'zerobit-worker@*' -n 30 --no-pager
   ```

   ログに「固定されたモデルと…ちがいます」と出るのは正しい動きです（次で固定し直す）。

3. ZERO-BIT（本番・検証）と LUX GAMING（本番・検証）のそれぞれで、「設定」→「ローカルLLM」を開き、表示された ID が手順1の `ollama list` の ID と同じことを確かめてから「このモデルを固定」を押す

4. 「動作確認の仕事を積む」を押し、結果が「配送（正しい）」になること、「GPU に載っている割合」が 100% であることを確かめる。`nvidia-smi` で2枚とも使われていれば分けて載っています

5. 戻すとき：手順2の `muse-glimmer:30b` を `gemma4:12b-it-q4_K_M` にして、手順3で固定し直す

## 困ったとき

- 「ZERO-BIT に断られました」：合言葉がちがうか、ZERO-BIT で止められています。登録し直して設定ファイルを書き換え、`sudo systemctl restart zerobit-worker@production`
- 「固定されたモデルと…ちがいます」：サーバーのモデルを替えたとき。ZERO-BIT で新しいモデルを固定し直す（替える前に答えを比べる）
- 「Ollama に … がありません」：設定ファイルの `ZB_MODEL=` のモデルを `ollama pull` する（例：`ollama pull muse-glimmer:30b`）
- GPU に載り切らない（「GPU に載っている割合」が 100% でない）：ほかのモデルが GPU に残っていないか `ollama ps` で確かめ、`ollama stop <モデル>` で外す
- 書類の写真の読み取りが「画像を読むには worker を 0.3.0 以上にしてください」で止まっている：上の「新しい版にする」をする（ZERO-BIT の「ローカルLLM」で worker の版が 0.3.0 以上になっていることを確かめる）
- 停電のあと：ディスクのパスフレーズを入れるまで、Ollama も worker も動きません。ZERO-BIT のホームに「ローカルLLMが止まっているようです」と出ます

## テスト

```sh
cd worker && npm test
```
