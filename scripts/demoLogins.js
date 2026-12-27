// Makes the demo logins listed in README.md on a running server. Safe to run again.
//
//   node scripts/demoLogins.js --url=https://your-app.example.com
//
// These passwords are public on purpose. The accounts have no special rights, and there is no demo admin.
const url = (process.argv.find((a) => a.startsWith('--url='))?.slice(6) || 'http://localhost:3000').replace(/\/$/, '');
const PASSWORD = 'tomato-demo-1';

const people = [
  { role: 'customer', name: 'Demo Customer', email: 'customer@demo.tomato.test', address: { lat: 28.62, lng: 77.215 } },
  { role: 'restaurant', name: 'Demo Kitchen', email: 'restaurant@demo.tomato.test', location: { lat: 28.6139, lng: 77.209 } },
  { role: 'rider', name: 'Demo Rider', email: 'rider@demo.tomato.test', capacity: 2 },
];
const menu = [{ name: 'Veg Biryani', price: 180 }, { name: 'Paneer Roll', price: 120 }, { name: 'Lassi', price: 60 }];

async function send(method, path, body, token) {
  const res = await fetch(url + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

for (const person of people) {
  const made = await send('POST', '/api/auth/register', { ...person, password: PASSWORD });
  if (made.status !== 201 && made.data.error?.code !== 'EMAIL_TAKEN') throw new Error(JSON.stringify(made.data));

  const login = await send('POST', '/api/auth/login', { email: person.email, password: PASSWORD });
  if (login.status !== 200) throw new Error(`${person.email} cannot log in: ${JSON.stringify(login.data)}`);

  if (person.role === 'restaurant') {
    const saved = await send('PUT', '/api/restaurants/me/menu', { items: menu }, login.data.token);
    if (saved.status !== 200) throw new Error(JSON.stringify(saved.data));
  }
  console.log(`OK  ${person.email}  id: ${login.data.user.id}`);
}
