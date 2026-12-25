
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  collection,
  doc,
  getDoc,
  getDocs,
  runTransaction,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';

import { auth, db } from '@/lib/firebase';

type CollectionName =
  | 'expenses'
  | 'incomes'
  | 'bills'
  | 'reminders'
  | 'documents';

type PendingCloudChange = {
  id: string;
  operation: 'save' | 'delete';
  collectionName: CollectionName;
  recordId: string;
  record?: any;
  deletedAt?: string;
};

function getPendingSyncKey(userId: string) {
  return `lifenest_pending_cloud_sync_${userId}`;
}

async function getPendingChanges(
  userId: string,
): Promise<PendingCloudChange[]> {
  const saved = await AsyncStorage.getItem(
    getPendingSyncKey(userId),
  );

  if (!saved) return [];

  const parsed = JSON.parse(saved);

  return Array.isArray(parsed) ? parsed : [];
}

async function savePendingChanges(
  userId: string,
  changes: PendingCloudChange[],
) {
  await AsyncStorage.setItem(
    getPendingSyncKey(userId),
    JSON.stringify(changes),
  );
}

const STORAGE_KEYS = {
  expenses: 'lifenest_expenses',
  incomes: 'lifenest_income',
  bills: 'lifenest_bills',
  reminders: 'lifenest_reminders',
  documents: 'lifenest_documents',
  monthlyBudget: 'lifenest_monthly_budget',
  categoryBudgets: 'lifenest_category_budgets',
};

function getUserStorageKeys(uid: string) {
  return {
    expenses: `${STORAGE_KEYS.expenses}_${uid}`,
    incomes: `${STORAGE_KEYS.incomes}_${uid}`,
    bills: `${STORAGE_KEYS.bills}_${uid}`,
    reminders: `${STORAGE_KEYS.reminders}_${uid}`,
    documents: `${STORAGE_KEYS.documents}_${uid}`,
    monthlyBudget: `${STORAGE_KEYS.monthlyBudget}_${uid}`,
    categoryBudgets: `${STORAGE_KEYS.categoryBudgets}_${uid}`,
  };
}

function validateUser(userId: string) {
  if (!userId || auth.currentUser?.uid !== userId) {
    throw new Error('Invalid user. Please sign in again.');
  }
}

function validateRecordId(recordId: string) {
  if (!recordId || !recordId.trim() || recordId.includes('/')) {
    throw new Error('Invalid record ID.');
  }
}

function getDeletionMarkerId(
  collectionName: CollectionName,
  recordId: string,
) {
  return `${collectionName}__${recordId}`;
}

function getRecordTimestamp(record: any): number {
  const value = record?.updatedAt || record?.createdAt || '';
  const timestamp = Date.parse(value);

  return Number.isFinite(timestamp) ? timestamp : 0;
}

function getChangeTimestamp(change: PendingCloudChange): string {
  return (
    change.record?.updatedAt ||
    change.record?.createdAt ||
    new Date().toISOString()
  );
}

function getPendingChangeVersion(change: PendingCloudChange) {
  if (change.operation === 'delete') {
    return change.deletedAt || '';
  }

  return getChangeTimestamp(change);
}

function isSamePendingChange(
  first: PendingCloudChange,
  second: PendingCloudChange,
) {
  return (
    first.id === second.id &&
    first.operation === second.operation &&
    getPendingChangeVersion(first) ===
      getPendingChangeVersion(second)
  );
}

// Add or replace a pending operation for the same record.
async function enqueuePendingChange(
  userId: string,
  change: PendingCloudChange,
) {
  validateUser(userId);

  const pending = await getPendingChanges(userId);

  const updated = pending.filter(
    item =>
      !(
        item.collectionName === change.collectionName &&
        item.recordId === change.recordId
      ),
  );

  updated.push(change);

  await savePendingChanges(userId, updated);

  console.log('PENDING CLOUD CHANGE QUEUED:', {
    operation: change.operation,
    collectionName: change.collectionName,
    recordId: change.recordId,
    totalPending: updated.length,
  });
}

// Remove only the exact operation that was successfully synced.
async function removePendingChange(
  userId: string,
  completedChange: PendingCloudChange,
) {
  validateUser(userId);

  const pending = await getPendingChanges(userId);

  const updated = pending.filter(
    item => !isSamePendingChange(item, completedChange),
  );

  await savePendingChanges(userId, updated);

  console.log('PENDING CLOUD CHANGE REMOVED:', {
    operation: completedChange.operation,
    collectionName: completedChange.collectionName,
    recordId: completedChange.recordId,
    remaining: updated.length,
  });
}

async function readLocalArray(key: string): Promise<any[]> {
  const saved = await AsyncStorage.getItem(key);

  if (!saved) return [];

  const parsed = JSON.parse(saved);

  return Array.isArray(parsed) ? parsed : [];
}

// Apply a save while protecting newer deletion markers.
async function applyCloudSave(
  userId: string,
  collectionName: CollectionName,
  record: any,
  updatedAt: string,
) {
  validateUser(userId);
  validateRecordId(record.id);

  const recordRef = doc(
    db,
    'users',
    userId,
    collectionName,
    record.id,
  );

  const markerRef = doc(
    db,
    'users',
    userId,
    'deletedRecords',
    getDeletionMarkerId(collectionName, record.id),
  );

  await runTransaction(db, async transaction => {
    const markerSnapshot = await transaction.get(markerRef);

    const markerTime = markerSnapshot.exists()
      ? Date.parse(markerSnapshot.data().deletedAt || '')
      : 0;

    const existingSnapshot = await transaction.get(recordRef);

    const existingTime = existingSnapshot.exists()
      ? getRecordTimestamp(existingSnapshot.data())
      : 0;

    const requestedSaveTime = Date.parse(updatedAt);

    // Do not restore a record deleted after this save.
    if (markerTime && markerTime >= requestedSaveTime) {
      return;
    }

    // Do not overwrite a newer cloud record.
    if (
      existingSnapshot.exists() &&
      existingTime > requestedSaveTime
    ) {
      return;
    }

    if (markerSnapshot.exists()) {
      transaction.delete(markerRef);
    }

    transaction.set(recordRef, {
      ...record,
      updatedAt,
    });
  });
}

// Apply a deletion and create its Firestore deletion marker.
async function applyCloudDelete(
  userId: string,
  collectionName: CollectionName,
  recordId: string,
  deletedAt: string,
) {
  validateUser(userId);
  validateRecordId(recordId);

  const recordRef = doc(
    db,
    'users',
    userId,
    collectionName,
    recordId,
  );

  const markerRef = doc(
    db,
    'users',
    userId,
    'deletedRecords',
    getDeletionMarkerId(collectionName, recordId),
  );

  const deletionApplied = await runTransaction(
    db,
    async transaction => {
      const markerSnapshot = await transaction.get(markerRef);
      const recordSnapshot = await transaction.get(recordRef);

      const existingDeletedAt = markerSnapshot.exists()
        ? Date.parse(markerSnapshot.data().deletedAt || '')
        : 0;

      const recordTime = recordSnapshot.exists()
        ? getRecordTimestamp(recordSnapshot.data())
        : 0;

      const requestedDeleteTime = Date.parse(deletedAt);

      // Protect a record that was saved after this deletion.
      if (
        recordSnapshot.exists() &&
        recordTime > requestedDeleteTime &&
        recordTime > existingDeletedAt
      ) {
        console.warn(
          'DELETE SKIPPED: A newer cloud record exists.',
          recordId,
        );

        return false;
      }

      const finalDeletedAt =
        existingDeletedAt > requestedDeleteTime
          ? new Date(existingDeletedAt).toISOString()
          : deletedAt;

      transaction.set(markerRef, {
        collectionName,
        recordId,
        deletedAt: finalDeletedAt,
      });

      transaction.delete(recordRef);

      return true;
    },
  );

  if (!deletionApplied) {
    throw new Error(
      'Deletion skipped because a newer cloud record exists.',
    );
  }

  const verification = await getDoc(markerRef);

  if (!verification.exists()) {
    throw new Error(
      'Deletion marker was not created in Firestore.',
    );
  }

  console.log('DELETION MARKER VERIFIED:', markerRef.path);
}

// Save or update one record in Firestore.
export async function saveCloudRecord(
  userId: string,
  collectionName: CollectionName,
  record: any,
) {
  validateUser(userId);
  validateRecordId(record?.id);

  const updatedAt = new Date().toISOString();

  const updatedRecord = {
    ...record,
    updatedAt,
  };

  const pendingChange: PendingCloudChange = {
    id: `${collectionName}_${record.id}`,
    operation: 'save',
    collectionName,
    recordId: record.id,
    record: updatedRecord,
  };

  // Queue first so the operation survives an app close or network loss.
  await enqueuePendingChange(userId, pendingChange);

  try {
    await applyCloudSave(
      userId,
      collectionName,
      updatedRecord,
      updatedAt,
    );

    await removePendingChange(userId, pendingChange);

    console.log('FIREBASE SAVE SUCCESS:', {
      collectionName,
      recordId: record.id,
    });
  } catch (error) {
    console.warn(
      'Cloud save is waiting for retry:',
      error,
    );

    const pending = await getPendingChanges(userId);

    console.log('SAVE STILL PENDING:', {
      recordId: record.id,
      pending: pending.length,
    });
  }
}

// Delete a record and create a deletion marker.
export async function deleteCloudRecord(
  userId: string,
  collectionName: CollectionName,
  recordId: string,
) {
  validateUser(userId);
  validateRecordId(recordId);

  const deletedAt = new Date().toISOString();

  const pendingChange: PendingCloudChange = {
    id: `${collectionName}_${recordId}`,
    operation: 'delete',
    collectionName,
    recordId,
    deletedAt,
  };

  // Save the deletion locally before trying Firestore.
  await enqueuePendingChange(userId, pendingChange);

  try {
    await applyCloudDelete(
      userId,
      collectionName,
      recordId,
      deletedAt,
    );

    await removePendingChange(userId, pendingChange);

    console.log('FIREBASE DELETE VERIFIED:', {
      collectionName,
      recordId,
    });
  } catch (error) {
    console.warn(
      'Cloud delete is waiting for retry:',
      error,
    );

    const pending = await getPendingChanges(userId);

    console.log('DELETE STILL PENDING:', {
      recordId,
      pending: pending.length,
    });
  }
}

async function uploadRecords(
  userId: string,
  collectionName: CollectionName,
  records: any[],
): Promise<number> {
  let uploaded = 0;

  for (const record of records) {
    if (
      !record ||
      typeof record.id !== 'string' ||
      !record.id.trim() ||
      record.id.includes('/')
    ) {
      continue;
    }

    const recordRef = doc(
      db,
      'users',
      userId,
      collectionName,
      record.id,
    );

    const existingRecord = await getDoc(recordRef);

    if (existingRecord.exists()) {
      continue;
    }

    const updatedAt =
      record.updatedAt ||
      record.createdAt ||
      new Date().toISOString();

    await applyCloudSave(
      userId,
      collectionName,
      record,
      updatedAt,
    );

    uploaded++;
  }

  return uploaded;
}

// First-time migration of local data to Firestore.
export async function migrateLocalDataToFirestore(userId: string) {
  validateUser(userId);

  const keys = getUserStorageKeys(userId);

  const migrationRef = doc(
    db,
    'users',
    userId,
    'metadata',
    'financeMigration',
  );

  const migrationSnapshot = await getDoc(migrationRef);

  if (migrationSnapshot.exists()) {
    return {
      alreadyMigrated: true,
      uploaded: 0,
    };
  }

  const expenses = await readLocalArray(keys.expenses);
  const incomes = await readLocalArray(keys.incomes);
  const bills = await readLocalArray(keys.bills);
  const reminders = await readLocalArray(keys.reminders);

  const uploadedExpenses = await uploadRecords(
    userId,
    'expenses',
    expenses,
  );

  const uploadedIncomes = await uploadRecords(
    userId,
    'incomes',
    incomes,
  );

  const uploadedBills = await uploadRecords(
    userId,
    'bills',
    bills,
  );

  const uploadedReminders = await uploadRecords(
    userId,
    'reminders',
    reminders,
  );

  const monthlyBudget = await AsyncStorage.getItem(
    keys.monthlyBudget,
  );

  if (monthlyBudget !== null) {
    const budgetRef = doc(
      db,
      'users',
      userId,
      'budgets',
      'monthly',
    );

    const existingBudget = await getDoc(budgetRef);

    if (!existingBudget.exists()) {
      const amount = Number(monthlyBudget);

      if (Number.isFinite(amount)) {
        await setDoc(budgetRef, { amount });
      }
    }
  }

  const categoryBudgets = await AsyncStorage.getItem(
    keys.categoryBudgets,
  );

  if (categoryBudgets !== null) {
    const categoryBudgetRef = doc(
      db,
      'users',
      userId,
      'budgets',
      'categories',
    );

    const existingCategoryBudgets = await getDoc(
      categoryBudgetRef,
    );

    if (!existingCategoryBudgets.exists()) {
      const values = JSON.parse(categoryBudgets);

      await setDoc(categoryBudgetRef, { values });
    }
  }

  await setDoc(migrationRef, {
    completed: true,
    completedAt: serverTimestamp(),
  });

  return {
    alreadyMigrated: false,
    uploaded:
      uploadedExpenses +
      uploadedIncomes +
      uploadedBills +
      uploadedReminders,
  };
}

// Migrate existing local documents separately from finance data.
export async function migrateLocalDocumentsToFirestore(userId: string) {
  validateUser(userId);

  const keys = getUserStorageKeys(userId);

  const migrationRef = doc(
    db,
    'users',
    userId,
    'metadata',
    'documentsMigration',
  );

  const migrationSnapshot = await getDoc(migrationRef);

  if (migrationSnapshot.exists()) {
    return { alreadyMigrated: true, uploaded: 0 };
  }

  const documents = await readLocalArray(keys.documents);

  // Do not mark migration complete when this device has no documents.
  // Another device may still hold the original documents.
  if (documents.length === 0) {
    return { alreadyMigrated: false, uploaded: 0 };
  }

  const uploaded = await uploadRecords(
    userId,
    'documents',
    documents,
  );

  await setDoc(migrationRef, {
    completed: true,
    completedAt: serverTimestamp(),
  });

  return { alreadyMigrated: false, uploaded };
}

// Download cloud data and merge it with local data.
export async function downloadCloudDataToLocal(userId: string) {
  validateUser(userId);

  const keys = getUserStorageKeys(userId);

  const collectionNames = [
    'expenses',
    'incomes',
    'bills',
    'reminders',
    'documents',
  ] as const;

  const pending = await getPendingChanges(userId);

  console.log('PENDING CHANGES BEFORE DOWNLOAD:', {
    count: pending.length,
    changes: pending.map(change => ({
      operation: change.operation,
      collectionName: change.collectionName,
      recordId: change.recordId,
    })),
  });

  const deletionSnapshot = await getDocs(
    collection(db, 'users', userId, 'deletedRecords'),
  );

  const deletionMarkers = new Map<string, number>();

  for (const markerDoc of deletionSnapshot.docs) {
    const marker = markerDoc.data();

    if (
      marker.collectionName &&
      marker.recordId &&
      marker.deletedAt
    ) {
      deletionMarkers.set(
        getDeletionMarkerId(
          marker.collectionName,
          marker.recordId,
        ),
        Date.parse(marker.deletedAt) || 0,
      );
    }
  }

  for (const collectionName of collectionNames) {
    validateUser(userId);

    const cloudSnapshot = await getDocs(
      collection(db, 'users', userId, collectionName),
    );

    const cloudRecords = cloudSnapshot.docs.map(
      snapshot => snapshot.data(),
    );

    const localRecords = await readLocalArray(
      keys[collectionName],
    );

    const merged = new Map<string, any>();

    const addIfNewer = (record: any) => {
      if (!record || typeof record.id !== 'string') {
        return;
      }

      const markerTime =
        deletionMarkers.get(
          getDeletionMarkerId(collectionName, record.id),
        ) || 0;

      const recordTime = getRecordTimestamp(record);

      if (markerTime && markerTime >= recordTime) {
        return;
      }

      const existing = merged.get(record.id);

      if (
        !existing ||
        recordTime > getRecordTimestamp(existing)
      ) {
        merged.set(record.id, record);
      }
    };

    for (const record of cloudRecords) {
      addIfNewer(record);
    }

    for (const record of localRecords) {
      addIfNewer(record);
    }

    for (const change of pending) {
      if (change.collectionName !== collectionName) {
        continue;
      }

      if (change.operation === 'delete') {
        merged.delete(change.recordId);
      } else if (
        change.operation === 'save' &&
        change.record
      ) {
        addIfNewer({
          ...change.record,
          updatedAt: getChangeTimestamp(change),
        });
      }
    }

    await AsyncStorage.setItem(
      keys[collectionName],
      JSON.stringify(Array.from(merged.values())),
    );
  }

  const monthlyBudgetRef = doc(
    db,
    'users',
    userId,
    'budgets',
    'monthly',
  );

  const monthlyBudgetSnapshot = await getDoc(
    monthlyBudgetRef,
  );

  if (monthlyBudgetSnapshot.exists()) {
    const amount = Number(
      monthlyBudgetSnapshot.data().amount,
    );

    if (Number.isFinite(amount) && amount > 0) {
      await AsyncStorage.setItem(
        keys.monthlyBudget,
        String(amount),
      );
    }
  }

  const categoryBudgetRef = doc(
    db,
    'users',
    userId,
    'budgets',
    'categories',
  );

  const categoryBudgetSnapshot = await getDoc(
    categoryBudgetRef,
  );

  if (categoryBudgetSnapshot.exists()) {
    const values = categoryBudgetSnapshot.data().values;

    if (
      values &&
      typeof values === 'object' &&
      !Array.isArray(values)
    ) {
      await AsyncStorage.setItem(
        keys.categoryBudgets,
        JSON.stringify(values),
      );
    }
  }
}

// Retry cloud changes that failed earlier.
export async function flushPendingCloudChanges(userId: string) {
  validateUser(userId);

  const pending = await getPendingChanges(userId);

  console.log('STARTING PENDING CLOUD SYNC:', {
    pending: pending.length,
  });

  let synced = 0;

  for (const change of pending) {
    try {
      validateUser(userId);

      if (change.operation === 'save' && change.record) {
        const updatedAt = getChangeTimestamp(change);

        await applyCloudSave(
          userId,
          change.collectionName,
          change.record,
          updatedAt,
        );
      } else if (change.operation === 'delete') {
        await applyCloudDelete(
          userId,
          change.collectionName,
          change.recordId,
          change.deletedAt || new Date().toISOString(),
        );
      } else {
        throw new Error('Invalid pending cloud change.');
      }

      await removePendingChange(userId, change);

      synced++;

      console.log('PENDING CLOUD CHANGE SYNCED:', {
        operation: change.operation,
        collectionName: change.collectionName,
        recordId: change.recordId,
      });
    } catch (error) {
      console.error('Pending cloud sync failed:', {
        operation: change.operation,
        collectionName: change.collectionName,
        recordId: change.recordId,
        error,
      });
    }
  }

  const remaining = await getPendingChanges(userId);

  const result = {
    synced,
    pending: remaining.length,
  };

  console.log('PENDING CLOUD SYNC RESULT:', result);

  return result;
}
