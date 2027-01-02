process.env.VERCEL = '1';
const {handler} = await import('./server.mjs');

export default handler;
