import { createApp } from './app.js';

const port = Number(process.env.PORT) || 3000;
const { server } = createApp();
server.listen(port, () => {
  console.log(`One of a Kind is running on http://localhost:${port}  (host screen: /host)`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
