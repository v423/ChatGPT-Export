'use strict';

const { createServer } = require('./index');

async function main() {
  const app = createServer({ host: '127.0.0.1', port: 0 });
  const { port } = await app.listen();
  process.stdin.once('end', () => app.server.close(() => process.exit(0)));
  process.stdin.resume();
  console.log('ARCHIVE_PORT=' + port);
}

main().catch(error => {
  console.log('ARCHIVE_ERROR=' + error.message.replace(/[\r\n]+/g, ' '));
  process.exitCode = 1;
});
