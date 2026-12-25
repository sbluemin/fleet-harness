// node scripts/e2e-control.mjs <socket> '{"cmd":"eval","label":"main","js":"return document.title"}'
import { connect } from "node:net";
const [socket, ...commands] = process.argv.slice(2);
const stream = connect(socket);
let left = commands.length, buffer = "";
stream.on("data", (chunk) => {
  buffer += chunk;
  for (let at; (at = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(at + 1)) { console.log(buffer.slice(0, at)); if (--left === 0) stream.end(); }
});
stream.on("error", (error) => { console.error(error.message); process.exit(1); });
for (const command of commands) stream.write(`${command}\n`);
