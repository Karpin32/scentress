const sdk = 'https://www.gstatic.com/firebasejs/11.10.0/';
const config = {
  apiKey: 'AIzaSyDepu-qCYSt6f-RZKyrWw8ojzx8Y1hmVmg',
  authDomain: 'scentress-4ce59.firebaseapp.com',
  projectId: 'scentress-4ce59',
  appId: '1:950471531333:web:95e15759bd8d5c1335bc2c',
  databaseURL: 'https://scentress-4ce59-default-rtdb.asia-southeast1.firebasedatabase.app',
};
let connection;

function connect() {
  connection ??= Promise.all([
    import(sdk + 'firebase-app.js'),
    import(sdk + 'firebase-database.js'),
  ]).then(([appSdk, databaseSdk]) => {
    const app = appSdk.getApps().find(app => app.name === '[DEFAULT]') ?? appSdk.initializeApp(config);
    return { app, database: databaseSdk.getDatabase(app), ...databaseSdk };
  }).catch(error => {
    connection = undefined;
    throw error;
  });
  return connection;
}

export async function saveClear(stage, nickname, clearedAt) {
  const [{ app, database, ref, runTransaction }, authSdk] = await Promise.all([
    connect(), import(sdk + 'firebase-auth.js'),
  ]);
  const auth = authSdk.getAuth(app);
  await auth.authStateReady();
  const user = auth.currentUser ?? (await authSdk.signInAnonymously(auth)).user;
  const target = ref(database, 'challengeClears/' + stage + '/' + user.uid);
  const result = await runTransaction(target, current => current === null ? { nickname, clearedAt } : undefined);
  return result.committed;
}

export async function readClears(stage) {
  const { database, ref, get, query, orderByChild, limitToLast } = await connect();
  const list = query(ref(database, 'challengeClears/' + stage), orderByChild('clearedAt'), limitToLast(50));
  const snapshot = await get(list);
  const records = [];
  snapshot.forEach(child => { records.push(child.val()); });
  return records.reverse();
}
