export const handler = async () => ({
  statusCode: 410,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify({ error: 'This API was retired. Use the Firebase Hosting site for account and campus data.' })
});
