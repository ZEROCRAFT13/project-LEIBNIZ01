// 画面のテストで動かすアプリに、node の --import で先に読み込ませる（start.ts）。アプリのコードからは読み込まない。
//   ・このパソコンの中（DB と自分自身）以外への接続を止める。Amazon・freee・Gmail・Claude・ローカルLLM につながない
//   ・テストが途中で止まったら、アプリも終わる（標準入力が閉じたことで気づく）
import net from "node:net";

const LOCAL = ["localhost", "127.0.0.1", "::1"];
const connect = net.Socket.prototype.connect;

net.Socket.prototype.connect = function (...args) {
  // connect(options)・connect(port, host)・connect(path) と、net.connect() が渡す [options, callback] の形がある
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = typeof first === "object" ? first : { port: first, host: typeof args[1] === "string" ? args[1] : undefined };
  const host = options.host ?? "localhost";
  if (!options.path && !LOCAL.includes(host)) {
    console.error(`外への接続を止めました: ${host}`);
    throw new Error(`画面のテストでは、外に接続しません: ${host}`);
  }
  return connect.apply(this, args);
};

process.stdin.resume().on("end", () => process.exit());
