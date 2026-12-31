# 検査アプリ（出荷前の自動検査）

検査するPC（Windows の監査モード）で動かし、測った結果を基幹システムの②の検品に送る。決まりは `docs/spec/F06-assembly.md` の「自動検査」。

## USB の SSD の用意（1回だけ）

1. GitHub の Actions →「検査アプリ」→ いちばん新しい成功した実行の Artifacts から `zerobit-bench` を取り、USB の SSD のフォルダに展開する。
2. `bench.example.json` を `bench.json` という名前で写し、`serverUrl` に基幹システムの URL を書く。
3. 同じフォルダの `tools` に、公式の配布元から取った次のソフトを置く（git には入れない）。
   - `tools\diskspd.exe` … [DiskSpd](https://github.com/microsoft/diskspd/releases) の zip の中の `amd64\diskspd.exe`
   - `tools\Cinebench\Cinebench.exe` … [Cinebench 2026](https://www.maxon.net/en/downloads) の zip の中身をそのまま
   - `tools\PawnIO_setup.exe` … [PawnIO](https://github.com/namazso/PawnIO.Setup/releases)。CPU の温度を読むための部品。アプリが検査の間だけ入れて、終わったら消す
4. 管理者のコマンドプロンプトで `zerobit-bench.exe --check` を動かすと、基幹システムにつながずに、SSD の測定と道具がそろっているかだけを確かめられる。

足りないソフトがあっても止まらない。その項目は「測れませんでした」として送り、②の画面で手で入れる。

## 1台ごとの流れ

1. 検品の②の画面で「自動検査を始める」を押し、コードを出す（15分・1回だけ）。
2. 検査するPCで `zerobit-bench.exe` を動かし、コードを入れる。管理番号と機種を確かめて `y`。
3. SSD と Cinebench は自動で進む。最後に、負荷試験のソフトを手で始めて Enter、決めた時間が過ぎたら止めて Enter。
4. 結果が送られると、②の画面に出る。合否は人が決める。
5. ライセンス認証を確かめ、Sysprep（OOBE・一般化・シャットダウン）で終わらせる。Sysprep はアプリからは動かさない。

- 送れなかった結果は USB に残り、12時間以内にもう一度動かすと送り直す。測った結果と Cinebench の出力は `logs\管理番号\` に残る。
- 基幹システムの合言葉は、アプリにも USB にも入れない。

## 作り方

- `Core/` … 送る形、DiskSpd と Cinebench の結果の読み方、温度のまとめ方。Windows でなくてもテストできる
- `App/` … Windows でだけ動くところ（部品とセンサーの読み取り、ソフトの起動、画面）
- `dotnet test bench/Tests`（.NET 10 の SDK が要る）。項目を足すときは、`Core/Report.cs` と `app/src/lib/benchmark-calc.ts` の両方に足す

温度の読み取りには [LibreHardwareMonitorLib](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor)（MPL 2.0）をそのまま使う。

## 本物の PC でまだ確かめていないこと

- Cinebench 2026 の出力から点数を読めるか（公式の説明に出力の形がないので、前の版と同じ `CB 点数` の行を探している）。読めないときは `logs` の `cinebench-*.txt` を見て、`Core/Cinebench.cs` を直す
- 新しい PC で Cinebench の使用許諾の画面が出るか
- PawnIO が画面なしで入り、消えるか。CPU・GPU の温度を正しく読めるか
- SSD のシリアルが、組立で読んだラベルと合うか
