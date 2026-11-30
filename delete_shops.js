import { initializeApp } from 'firebase/app';
import { getAuth, signInAnonymously } from 'firebase/auth';
import { getFirestore, collection, getDocs, deleteDoc, doc } from 'firebase/firestore';
import fs from 'fs';

const rawConfig = JSON.parse(fs.readFileSync('./firebase-applet-config.json', 'utf-8'));
const app = initializeApp(rawConfig);
const auth = getAuth(app);
const db = getFirestore(app);

async function run() {
  await signInAnonymously(auth);
  const snap = await getDocs(collection(db, 'shops'));
  console.log('TOTAL_SHOPS BEFORE:', snap.size);

  for (const docSnap of snap.docs) {
    const data = docSnap.data();
    const phone = docSnap.id;
    const email = data.email || data.adminEmail;
    
    // Keep only if email is present and valid
    if (email && typeof email === 'string' && email.includes('@')) {
      console.log(`KEEPING shop: ${phone} (${data.storeName || 'N/A'}) - Email: ${email}`);
    } else {
      console.log(`DELETING shop: ${phone} (${data.storeName || 'N/A'}) - No email`);
      await deleteDoc(doc(db, 'shops', phone));
    }
  }

  const snapAfter = await getDocs(collection(db, 'shops'));
  console.log('TOTAL_SHOPS AFTER:', snapAfter.size);
  snapAfter.forEach(docSnap => {
    console.log('Remaining shop:', docSnap.id, docSnap.data().storeName);
  });

  process.exit(0);
}

run().catch(err => {
  console.error('Error deleting shops:', err);
  process.exit(1);
});
