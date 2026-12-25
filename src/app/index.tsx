
import { auth } from '@/lib/firebase';
import {
  deleteCloudRecord,
  downloadCloudDataToLocal,
  flushPendingCloudChanges,
  migrateLocalDataToFirestore,
  migrateLocalDocumentsToFirestore,
  saveCloudRecord,
} from '@/lib/firestore-sync';
import { DateTimePicker } from '@expo/ui/community/datetime-picker';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CameraView } from 'expo-camera';
import { Directory, File, Paths } from 'expo-file-system';
import { recognizeText } from 'expo-mlkit-ocr';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { signOut } from 'firebase/auth';
import { createElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { supabase } from '../lib/supabase';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

type OCRBoundingBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type OCRTextElement = {
  text: string;
  boundingBox: OCRBoundingBox;
};

type OCRTextLine = {
  text: string;
  boundingBox: OCRBoundingBox;
  elements: OCRTextElement[];
};

type OCRTextBlock = {
  text: string;
  boundingBox: OCRBoundingBox;
  lines: OCRTextLine[];
};

type OCRPageLayout = {
  text: string;
  blocks: OCRTextBlock[];
};

type DynamicField = {
  key: string;
  label: string;
  value: string | null;
  type: 'text' | 'number' | 'date' | 'currency' | 'identifier' | 'boolean';
};

type DocumentAnalysis = {
  documentType: string;
  category: string;
  subcategory: string | null;
  categoryIsNew: boolean;
  subcategoryIsNew: boolean;
  classificationConfidence: number;
  classificationReason: string;
  title: string | null;
  provider: string | null;
  personName: string | null;
  amount: number | null;
  currency: string | null;
  billDate: string | null;
  dueDate: string | null;
  expiryDate: string | null;
  invoiceNumber: string | null;
  paymentMode: string | null;
  lineItems: {
    name: string;
    amount: number | null;
    date: string | null;
  }[];
  reminders: string[];
  notes: string;
  customFields: DynamicField[];
};

type SubcategoryItem = {
  id: string;
  name: string;
  isCustom?: boolean;
};

type CategoryItem = {
  id: string;
  name: string;
  icon: string;
  color: string;
  background: string;
  isCustom?: boolean;
  subcategories: SubcategoryItem[];
};


type DocumentItem = {
  id: string;
  title: string;
  detail: string;
  mimeType: string;
  uri: string;
  webFileId?: string;
  category?: string;
  subcategory?: string;
  categoryId?: string;
  subcategoryId?: string;
  extractedText?: string;
  ocrLayout?: OCRPageLayout[];
  aiAnalysis?: DocumentAnalysis;
};


const readBlobAsBase64 = (file: Blob): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIndex = result.indexOf(',');
      if (commaIndex < 0) {
        reject(new Error('Could not read the selected document.'));
        return;
      }
      resolve(result.slice(commaIndex + 1));
    };
    reader.onerror = () => reject(reader.error || new Error('Could not read the selected document.'));
    reader.readAsDataURL(file);
  });
};

const getWebDocumentMimeType = (file: Blob & { name?: string; type: string }): string => {
  if (file.type) return file.type.toLowerCase();
 const name = file.name?.toLowerCase() ?? '';
  if (name.endsWith('.pdf')) return 'application/pdf';
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.webp')) return 'image/webp';
  if (name.endsWith('.heic')) return 'image/heic';
  return 'image/jpeg';
};

const saveWebDocumentFile = async (id: string, file: Blob): Promise<void> => {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('LifeNestDocumentsDB', 1);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('documents')) {
        db.createObjectStore('documents');
      }
    };

    request.onerror = () => reject(request.error);

    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction('documents', 'readwrite');

      transaction.objectStore('documents').put(file, id);

      transaction.oncomplete = () => {
        db.close();
        resolve();
      };

      transaction.onerror = () => {
        db.close();
        reject(transaction.error);
      };
    };
  });
};

const getWebDocumentFile = async (id: string): Promise<Blob | null> => {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('LifeNestDocumentsDB', 1);

    request.onerror = () => reject(request.error);

    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('documents')) {
        db.close();
        resolve(null);
        return;
      }

      const transaction = db.transaction('documents', 'readonly');
      const getRequest = transaction.objectStore('documents').get(id);

      getRequest.onsuccess = () => {
        db.close();
        resolve(getRequest.result || null);
      };

      getRequest.onerror = () => {
        db.close();
        reject(getRequest.error);
      };
    };
  });
};

const deleteWebDocumentFile = async (id: string): Promise<void> => {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('LifeNestDocumentsDB', 1);

    request.onerror = () => reject(request.error);

    request.onsuccess = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains('documents')) {
        db.close();
        resolve();
        return;
      }

      const transaction = db.transaction('documents', 'readwrite');
      transaction.objectStore('documents').delete(id);

      transaction.oncomplete = () => {
        db.close();
        resolve();
      };

      transaction.onerror = () => {
        db.close();
        reject(transaction.error);
      };
    };
  });
};


type PendingDocument = {
  uri: string;
  title: string;
  mimeType: string;
  detail: string;
  webFileId?: string;
  extractedText?: string;
  ocrLayout?: OCRPageLayout[];
  aiAnalysis?: DocumentAnalysis;
};


type ExpenseItem = {
  id: string; amount: number; category: string; description: string; date: string;
  sourceBillId?: string; sourceDocumentId?: string; createdAt: string;
};
type IncomeItem = {
  id: string; amount: number; source: string; description: string; date: string; createdAt: string;
};
type BillItem = {
  id: string; title: string; provider: string; amount: number; currency: string;
  dueDate: string | null; notes: string; status: 'pending' | 'paid';
  documentId?: string; expenseId?: string; createdAt: string;
  repeatEvery?: number; repeatUnit?: RepeatUnit;
};
type RepeatUnit = 'day' | 'week' | 'month';
type BillRepeatPreset = 'once' | 'monthly' | 'quarterly' | 'halfYearly' | 'yearly' | 'custom';
type ReminderItem = {
  id: string; title: string; dueDate: string; dueTime?: string; notes: string; completed: boolean;
  notificationId?: string; notificationIds?: string[]; repeatEvery?: number; repeatUnit?: RepeatUnit;
  repeatAnchorDate?: string; repeatOccurrence?: number;
  type: 'bill' | 'expiry' | 'custom'; linkedBillId?: string; sourceDocumentId?: string; createdAt: string;
};

const EXPENSE_STORAGE_KEY = 'lifenest_expenses';
const INCOME_STORAGE_KEY = 'lifenest_income';
const BILL_STORAGE_KEY = 'lifenest_bills';
const REMINDER_STORAGE_KEY = 'lifenest_reminders';
const BUDGET_STORAGE_KEY = 'lifenest_monthly_budget';
const CATEGORY_BUDGET_STORAGE_KEY = 'lifenest_category_budgets';
const DEFAULT_MONTHLY_BUDGET = 20000;
const EXPENSE_CATEGORIES = ['Food', 'Transport', 'Shopping', 'Bills', 'Health', 'Education', 'Other'] as const;
const INCOME_SOURCES = ['Salary', 'Business', 'Freelance', 'Investment', 'Other'] as const;

function getLocalDateString(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizeDateInput(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  let year = 0;
  let month = 0;
  let day = 0;
  const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const indianMatch = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (isoMatch) {
    year = Number(isoMatch[1]); month = Number(isoMatch[2]); day = Number(isoMatch[3]);
  } else if (indianMatch) {
    day = Number(indianMatch[1]); month = Number(indianMatch[2]); year = Number(indianMatch[3]);
  } else {
    return null;
  }
  const parsed = new Date(year, month - 1, day);
  if (!Number.isFinite(parsed.getTime()) || parsed.getFullYear() !== year ||
      parsed.getMonth() !== month - 1 || parsed.getDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getNextBillDueDate(value: string, every: number, unit: RepeatUnit): string {
  const normalized = normalizeDateInput(value);
  if (!normalized) return value;
  const [year, month, day] = normalized.split('-').map(Number);
  if (unit === 'day') {
    const next = new Date(year, month - 1, day + every);
    return getLocalDateString(next);
  }
  if (unit === 'week') {
    const next = new Date(year, month - 1, day + every * 7);
    return getLocalDateString(next);
  }
  const targetMonthIndex = month - 1 + every;
  const targetYear = year + Math.floor(targetMonthIndex / 12);
  const targetMonth = targetMonthIndex % 12;
  const lastDay = new Date(targetYear, targetMonth + 1, 0).getDate();
  return getLocalDateString(new Date(targetYear, targetMonth, Math.min(day, lastDay)));
}

function formatDateLabel(value: string | null | undefined): string {
  if (!value) return 'No date set';
  const normalized = normalizeDateInput(value);
  if (!normalized) return value;
  const [year, month, day] = normalized.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric',
  });
}

function getBillOverdueDays(dueDate: string | null | undefined, today = getLocalDateString()): number {
  const normalized = dueDate ? normalizeDateInput(dueDate) : null;
  if (!normalized || normalized >= today) return 0;
  const [year, month, day] = normalized.split('-').map(Number);
  const [todayYear, todayMonth, todayDay] = today.split('-').map(Number);
  const dueUtc = Date.UTC(year, month - 1, day);
  const todayUtc = Date.UTC(todayYear, todayMonth - 1, todayDay);
  return Math.max(0, Math.floor((todayUtc - dueUtc) / 86400000));
}

function combineReminderDateTime(dateValue: string, timeValue = '09:00'): Date {
  const normalized = normalizeDateInput(dateValue);
  const [year, month, day] = (normalized || getLocalDateString()).split('-').map(Number);
  const [hour, minute] = timeValue.split(':').map(Number);
  return new Date(year, month - 1, day, hour || 0, minute || 0, 0, 0);
}

function isReminderOverdue(reminder: ReminderItem): boolean {
  return combineReminderDateTime(
    reminder.dueDate,
    reminder.dueTime || '09:00',
  ).getTime() < Date.now();
}

function addReminderInterval(baseDateValue: string, interval: number, unit: RepeatUnit, occurrence: number): string {
  const normalized = normalizeDateInput(baseDateValue) || getLocalDateString();
  const [year, month, day] = normalized.split('-').map(Number);
  if (unit === 'month') {
    // Calculate from the original date so a 31st does not permanently become the 28th after February.
    const monthIndex = year * 12 + (month - 1) + interval * occurrence;
    const targetYear = Math.floor(monthIndex / 12);
    const targetMonth = monthIndex % 12;
    const lastDay = new Date(targetYear, targetMonth + 1, 0).getDate();
    return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
  }
  const daysToAdd = interval * occurrence * (unit === 'week' ? 7 : 1);
  return getLocalDateString(new Date(year, month - 1, day + daysToAdd));
}

function getRecurringDates(reminder: ReminderItem, count: number): string[] {
  if (!reminder.repeatEvery || !reminder.repeatUnit) return [reminder.dueDate];
  const dates: string[] = [];
  const anchorDate = reminder.repeatAnchorDate || reminder.dueDate;
  const startOccurrence = reminder.repeatOccurrence || 0;
  for (let occurrence = startOccurrence; dates.length < count && occurrence < startOccurrence + 1000; occurrence += 1) {
    const date = addReminderInterval(anchorDate, reminder.repeatEvery, reminder.repeatUnit, occurrence);
    if (combineReminderDateTime(date, reminder.dueTime || '09:00').getTime() > Date.now()) dates.push(date);
  }
  return dates;
}

function getNextRecurringOccurrence(reminder: ReminderItem): { date: string; occurrence: number } | null {
  if (!reminder.repeatEvery || !reminder.repeatUnit) return null;
  const anchorDate = reminder.repeatAnchorDate || reminder.dueDate;
  const startOccurrence = (reminder.repeatOccurrence || 0) + 1;
  for (let occurrence = startOccurrence; occurrence < startOccurrence + 1000; occurrence += 1) {
    const date = addReminderInterval(anchorDate, reminder.repeatEvery, reminder.repeatUnit, occurrence);
    if (combineReminderDateTime(date, reminder.dueTime || '09:00').getTime() > Date.now()) return { date, occurrence };
  }
  return null;
}

function getNextPendingOccurrence(reminder: ReminderItem): { date: string; occurrence: number } | null {
  if (!reminder.repeatEvery || !reminder.repeatUnit) return null;
  const anchorDate = reminder.repeatAnchorDate || reminder.dueDate;
  const startOccurrence = reminder.repeatOccurrence || 0;
  for (let occurrence = startOccurrence; occurrence < startOccurrence + 1000; occurrence += 1) {
    const date = addReminderInterval(anchorDate, reminder.repeatEvery, reminder.repeatUnit, occurrence);
    if (combineReminderDateTime(date, reminder.dueTime || '09:00').getTime() > Date.now()) return { date, occurrence };
  }
  return null;
}

function formatTimeValue(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function getTimePickerValue(timeValue: string): Date {
  const [hour, minute] = timeValue.split(':').map(Number);
  const value = new Date();
  value.setHours(Number.isFinite(hour) ? hour : 9, Number.isFinite(minute) ? minute : 0, 0, 0);
  return value;
}

function formatTimeLabel(timeValue?: string): string {
  const [hour, minute] = (timeValue || '09:00').split(':').map(Number);
  const value = new Date();
  value.setHours(hour || 0, minute || 0, 0, 0);
  return value.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}

// Use a new Android channel ID so phones do not keep the old channel's
// incorrect custom-sound setting. Android channel settings cannot be changed
// after the channel has been created on a device.
const REMINDER_NOTIFICATION_CHANNEL_ID = 'lifenest-reminders-v2';
const webReminderTimeouts = new Map<string, ReturnType<typeof setTimeout>>();

async function scheduleReminderNotification(
  reminder: ReminderItem,
  requestWebPermission = true,
): Promise<string | null> {
  if (reminder.completed) return null;

  const triggerDate = combineReminderDateTime(reminder.dueDate, reminder.dueTime || '09:00');
  if (triggerDate.getTime() <= Date.now()) return null;

  // Expo Notifications does not schedule browser notifications on the PWA.
  // Use the browser Notification API while the LifeNest tab is open instead.
  if (Platform.OS === 'web') {
    if (typeof window === 'undefined' || typeof Notification === 'undefined' || !window.isSecureContext) return null;
    let permission = Notification.permission;
    if (permission !== 'granted' && requestWebPermission && permission === 'default') {
      try { permission = await Notification.requestPermission(); }
      catch (error) { console.log('WEB REMINDER PERMISSION ERROR:', error); return null; }
    }
    if (permission !== 'granted') return null;

    const notificationId = `web-reminder-${reminder.id}-${Date.now()}`;
    const checkAndNotify = () => {
      const remaining = triggerDate.getTime() - Date.now();
      if (remaining <= 0) {
        try {
          if ('serviceWorker' in navigator) {
            void navigator.serviceWorker.getRegistration()
              .then(registration => {
                if (registration) {
                  return registration.showNotification('LifeNest Reminder', {
                    body: reminder.title,
                    icon: '/lifenest-192.png',
                    tag: reminder.id,
                    data: { reminderId: reminder.id, url: '/' },
                  });
                }
                if (Notification.permission === 'granted') {
                  new Notification('LifeNest Reminder', { body: reminder.title, tag: reminder.id });
                }
              })
              .catch(error => {
                console.log('WEB SERVICE WORKER NOTIFICATION ERROR:', error);
                if (Notification.permission === 'granted') {
                  new Notification('LifeNest Reminder', { body: reminder.title, tag: reminder.id });
                }
              });
          } else {
            new Notification('LifeNest Reminder', { body: reminder.title, tag: reminder.id });
          }
        } catch (error) { console.log('WEB REMINDER DISPLAY ERROR:', error); }
        webReminderTimeouts.delete(notificationId);
        return;
      }
      const timeout = setTimeout(checkAndNotify, Math.min(remaining, 2147480000));
      webReminderTimeouts.set(notificationId, timeout);
    };
    checkAndNotify();
    return notificationId;
  }

  // Ask permission before scheduling. Android 13+ displays the permission
  // prompt here when the user creates their first reminder.
  const currentPermission = await Notifications.getPermissionsAsync();
  const permission = currentPermission.status === 'granted'
    ? currentPermission
    : await Notifications.requestPermissionsAsync();
  if (permission.status !== 'granted') {
    console.log('REMINDER NOTIFICATION PERMISSION NOT GRANTED:', permission.status);
    return null;
  }

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(REMINDER_NOTIFICATION_CHANNEL_ID, {
      name: 'LifeNest reminders',
      importance: AndroidImportance.MAX,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#7054E8',
      // Do not set sound: 'default' here. Expo interprets it as a custom
      // sound resource on this channel in the current native build.
    });
  }

  return Notifications.scheduleNotificationAsync({
    content: {
      title: 'LifeNest Reminder',
      body: reminder.title,
      data: { reminderId: reminder.id, occurrenceDate: reminder.dueDate },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: triggerDate,
      ...(Platform.OS === 'android' ? { channelId: REMINDER_NOTIFICATION_CHANNEL_ID } : {}),
    },
  });
}

async function cancelReminderNotification(reminder: ReminderItem): Promise<void> {
  const ids = [...new Set([reminder.notificationId, ...(reminder.notificationIds || [])].filter((id): id is string => Boolean(id)))];
  if (Platform.OS === 'web') {
    ids.forEach(id => {
      const timeout = webReminderTimeouts.get(id);
      if (timeout) clearTimeout(timeout);
      webReminderTimeouts.delete(id);
    });
    return;
  }
  for (const id of ids) {
    try { await Notifications.cancelScheduledNotificationAsync(id); }
    catch (error) { console.log('REMINDER NOTIFICATION CANCEL ERROR:', error); }
  }
}

async function scheduleRecurringReminderNotifications(
  reminder: ReminderItem, count = 12, requestWebPermission = true,
): Promise<string[]> {
  if (!reminder.repeatEvery || !reminder.repeatUnit || reminder.completed) return [];
  const dates = getRecurringDates(reminder, count);
  const ids: string[] = [];
  for (const date of dates) {
    try {
      const id = await scheduleReminderNotification({
        ...reminder, dueDate: date, notificationId: undefined, notificationIds: undefined,
        repeatEvery: undefined, repeatUnit: undefined,
      }, requestWebPermission);
      if (id) ids.push(id);
    } catch (error) {
      console.log('RECURRING OCCURRENCE SCHEDULE ERROR:', date, error);
    }
  }
  return ids;
}

async function refreshRecurringReminder(reminder: ReminderItem, requestWebPermission = true): Promise<ReminderItem> {
  const next = getNextPendingOccurrence(reminder);
  const base = next ? { ...reminder, dueDate: next.date, repeatOccurrence: next.occurrence } : reminder;
  await cancelReminderNotification(reminder);
  const notificationIds = await scheduleRecurringReminderNotifications(base, 12, requestWebPermission);
  return { ...base, notificationId: undefined, notificationIds };
}

function formatINR(value: number): string {
  return `₹${Math.abs(value).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function isSameMonth(dateValue: string, monthKey: string): boolean {
  return dateValue.slice(0, 7) === monthKey;
}

type AIEditableField =
  | 'documentType'
  | 'category'
  | 'subcategory'
  | 'provider'
  | 'personName'
  | 'title'
  | 'amount'
  | 'currency'
  | 'billDate'
  | 'dueDate'
  | 'expiryDate'
  | 'invoiceNumber'
  | 'paymentMode'
  | 'notes';

const STORAGE_KEY = 'lifenest_documents';
const CATEGORY_STORAGE_KEY = 'lifenest_categories';
function getUserStorageKeys(uid: string) {
  return {
    expenses: `${EXPENSE_STORAGE_KEY}_${uid}`,
    incomes: `${INCOME_STORAGE_KEY}_${uid}`,
    bills: `${BILL_STORAGE_KEY}_${uid}`,
    reminders: `${REMINDER_STORAGE_KEY}_${uid}`,
    monthlyBudget: `${BUDGET_STORAGE_KEY}_${uid}`,
    categoryBudgets: `${CATEGORY_BUDGET_STORAGE_KEY}_${uid}`,
    documents: `${STORAGE_KEY}_${uid}`,
    categories: `${CATEGORY_STORAGE_KEY}_${uid}`,
  };
}

const LEGACY_OWNER_KEY = 'lifenest_legacy_owner_uid';
const API_BASE_URL = 'https://realm-enhanced-cove-strategic.trycloudflare.com';
const CATEGORIES = [
  { name: 'Bills', icon: 'receipt-outline', color: '#E89B42', background: '#FFF3E5' },
  { name: 'Receipts', icon: 'wallet-outline', color: '#239D83', background: '#E5F7F1' },
  { name: 'Identity', icon: 'person-outline', color: '#7054E8', background: '#F0ECFF' },
  { name: 'Certificates', icon: 'ribbon-outline', color: '#D65B83', background: '#FCEBF2' },
  { name: 'Warranty', icon: 'shield-checkmark-outline', color: '#3986C8', background: '#EAF4FC' },
  { name: 'Other', icon: 'folder-outline', color: '#8B84A5', background: '#F0EDF7' },
] as const;

const DEFAULT_CATEGORY_TREE: CategoryItem[] = CATEGORIES.map(category => ({
  id: category.name.toLowerCase().replace(/\s+/g, '-'),
  name: category.name,
  icon: category.icon,
  color: category.color,
  background: category.background,
  isCustom: false,
  subcategories: [],
}));

function makeSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'folder';
}

function makeUniqueId(prefix: string, name: string): string {
  return `${prefix}-${makeSlug(name)}-${Date.now().toString(36)}`;
}

function normalizeAnalysis(raw: any): DocumentAnalysis {
  const amountCandidate = typeof raw?.amount === 'string'
    ? Number(raw.amount.replace(/[^0-9.-]/g, ''))
    : Number(raw?.amount);
  const normalizedAmount = raw?.amount !== null && raw?.amount !== undefined &&
    Number.isFinite(amountCandidate) ? amountCandidate : null;
  return {
    documentType: typeof raw?.documentType === 'string' ? raw.documentType : 'Unknown Document',
    category: typeof raw?.category === 'string' ? raw.category : 'Other',
    subcategory: typeof raw?.subcategory === 'string' ? raw.subcategory : null,
    categoryIsNew: Boolean(raw?.categoryIsNew),
    subcategoryIsNew: Boolean(raw?.subcategoryIsNew),
    classificationConfidence: Number.isFinite(raw?.classificationConfidence)
      ? Math.max(0, Math.min(1, raw.classificationConfidence))
      : 0.5,
    classificationReason: typeof raw?.classificationReason === 'string' ? raw.classificationReason : '',
    title: typeof raw?.title === 'string' ? raw.title : null,
    provider: typeof raw?.provider === 'string' ? raw.provider : null,
    personName: typeof raw?.personName === 'string' ? raw.personName : null,
    amount: normalizedAmount,
    currency: typeof raw?.currency === 'string' ? raw.currency : null,
    billDate: typeof raw?.billDate === 'string' ? raw.billDate : null,
    dueDate: typeof raw?.dueDate === 'string' ? raw.dueDate : null,
    expiryDate: typeof raw?.expiryDate === 'string' ? raw.expiryDate : null,
    invoiceNumber: typeof raw?.invoiceNumber === 'string' ? raw.invoiceNumber : null,
    paymentMode: typeof raw?.paymentMode === 'string' ? raw.paymentMode : null,
    lineItems: Array.isArray(raw?.lineItems)
      ? raw.lineItems.map((item: any) => ({
          name: typeof item?.name === 'string' ? item.name : '',
          amount: typeof item?.amount === 'number' ? item.amount : null,
          date: typeof item?.date === 'string' ? item.date : null,
        }))
      : [],
    reminders: Array.isArray(raw?.reminders)
      ? raw.reminders.filter((item: unknown): item is string => typeof item === 'string')
      : [],
    notes: typeof raw?.notes === 'string' ? raw.notes : '',
    customFields: Array.isArray(raw?.customFields)
      ? raw.customFields
          .filter((field: any) => field && typeof field.label === 'string')
          .map((field: any, index: number) => ({
            key: typeof field.key === 'string' ? field.key : `custom_field_${index + 1}`,
            label: field.label,
            value: typeof field.value === 'string' ? field.value : null,
            type: ['text', 'number', 'date', 'currency', 'identifier', 'boolean'].includes(field.type)
              ? field.type
              : 'text',
          }))
      : [],
  };
}

function normalizeCategoryTree(saved: unknown): CategoryItem[] {
  const parsed = Array.isArray(saved) ? (saved as any[]) : [];
  const mergedDefaults = DEFAULT_CATEGORY_TREE.map(defaultCategory => {
    const existing = parsed.find(item =>
      item && (
        item.id === defaultCategory.id ||
        (typeof item.name === 'string' && item.name.toLowerCase() === defaultCategory.name.toLowerCase())
      )
    );

    return {
      ...defaultCategory,
      ...(existing || {}),
      id: defaultCategory.id,
      name: defaultCategory.name,
      isCustom: false,
      subcategories: Array.isArray(existing?.subcategories)
        ? existing.subcategories
            .filter((subcategory: any) => subcategory && typeof subcategory.name === 'string')
            .map((subcategory: any, index: number) => ({
              id: typeof subcategory.id === 'string' ? subcategory.id : `${defaultCategory.id}-sub-${index}`,
              name: subcategory.name,
              isCustom: Boolean(subcategory.isCustom),
            }))
        : [],
    } as CategoryItem;
  });

  const customCategories: CategoryItem[] = parsed
    .filter(item => item && item.isCustom === true && typeof item.name === 'string')
    .filter(item => !mergedDefaults.some(category => category.name.toLowerCase() === item.name.toLowerCase()))
    .map((item, index) => ({
      id: typeof item.id === 'string' ? item.id : `custom-category-${index}`,
      name: item.name,
      icon: typeof item.icon === 'string' ? item.icon : 'folder-outline',
      color: typeof item.color === 'string' ? item.color : '#7054E8',
      background: typeof item.background === 'string' ? item.background : '#F0ECFF',
      isCustom: true,
      subcategories: Array.isArray(item.subcategories)
        ? item.subcategories
            .filter((subcategory: any) => subcategory && typeof subcategory.name === 'string')
            .map((subcategory: any, subIndex: number) => ({
              id: typeof subcategory.id === 'string' ? subcategory.id : `custom-sub-${index}-${subIndex}`,
              name: subcategory.name,
              isCustom: true,
            }))
        : [],
    }));

  return [...mergedDefaults, ...customCategories];
}

export default function HomeScreen() {
  const userId = auth.currentUser?.uid;
  const userStorageKeys = useMemo(
    () => (userId ? getUserStorageKeys(userId) : null),
    [userId],
  );

  // Keep every finance record in the signed-in user's Firestore account.
  // Local state remains immediate; cloud failures are reported instead of being hidden.
  const syncFinanceSave = useCallback((
    collectionName: 'expenses' | 'incomes' | 'bills' | 'reminders',
    record: any,
  ) => {
    const activeUserId = auth.currentUser?.uid;
    if (!activeUserId || activeUserId !== userId) {
      console.error('Cloud save skipped: signed-in user is missing or changed.', collectionName, record.id);
      Alert.alert('Cloud sync unavailable', 'Please sign in again before saving changes to your account.');
      return;
    }

    void saveCloudRecord(activeUserId, collectionName, record).catch(error => {
      console.error(`Cloud save failed (${collectionName}):`, error);
      Alert.alert(
        'Cloud sync failed',
        'Your change is saved on this phone, but could not be uploaded to your account. Check your internet connection and try again.',
      );
    });
  }, [userId]);

 
const syncFinanceDelete = (
  collectionName: 'expenses' | 'incomes' | 'bills' | 'reminders',
  recordId: string,
) => {
  console.log('DELETE FUNCTION CALLED:', { collectionName, recordId });

  const activeUserId = auth.currentUser?.uid;

  console.log('DELETE USER CHECK:', {
    activeUserId,
    expectedUserId: userId,
  });

  if (!activeUserId || activeUserId !== userId) {
    console.error(
      'Cloud delete skipped: signed-in user is missing or changed.',
      collectionName,
      recordId,
    );
    Alert.alert(
      'Cloud sync unavailable',
      'Please sign in again before deleting account data.',
    );
    return;
  }

  console.log('CALLING deleteCloudRecord:', { collectionName, recordId });

  void deleteCloudRecord(activeUserId, collectionName, recordId)
    .then(() => {
      console.log('DELETE CLOUD FUNCTION COMPLETED:', recordId);
    })
    .catch(error => {
      console.error(`Cloud delete failed (${collectionName}):`, error);
      Alert.alert(
        'Cloud deletion failed',
        'The item was removed from this phone, but could not be deleted from your account. Check your internet connection and try again.',
      );
    });
};

  const [search, setSearch] = useState('');
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [categoryTree, setCategoryTree] = useState<CategoryItem[]>(DEFAULT_CATEGORY_TREE);
  const [loading, setLoading] = useState(true);

  const [sourceModalVisible, setSourceModalVisible] = useState(false);
  const [nameModalVisible, setNameModalVisible] = useState(false);
  const [expenseModalVisible, setExpenseModalVisible] = useState(false);
  const [categoryModalVisible, setCategoryModalVisible] = useState(false);
  const [ocrModalVisible, setOcrModalVisible] = useState(false);
  const [aiReviewVisible, setAiReviewVisible] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [ocrLoading, setOcrLoading] = useState(false);

  const [categoryEditorVisible, setCategoryEditorVisible] = useState(false);
  const [subcategoryEditorVisible, setSubcategoryEditorVisible] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newSubcategoryName, setNewSubcategoryName] = useState('');
  const [subcategoryParentId, setSubcategoryParentId] = useState<string | null>(null);

  const [pendingDocument, setPendingDocument] = useState<PendingDocument | null>(null);
  const [documentName, setDocumentName] = useState('');
  const [extractedText, setExtractedText] = useState('');
  const [aiAnalysis, setAiAnalysis] = useState<DocumentAnalysis | null>(null);

  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [selectedSubcategory, setSelectedSubcategory] = useState<string | null>(null);

  const [finalCategoryName, setFinalCategoryName] = useState('');
  const [finalSubcategoryName, setFinalSubcategoryName] = useState('');

  // Finance and reminder data are stored separately from documents/categories.
  const [expenses, setExpenses] = useState<ExpenseItem[]>([]);
  const [incomes, setIncomes] = useState<IncomeItem[]>([]);
  const [bills, setBills] = useState<BillItem[]>([]);
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [monthlyBudget, setMonthlyBudget] = useState(DEFAULT_MONTHLY_BUDGET);
  const [categoryBudgets, setCategoryBudgets] = useState<Record<string, number>>({});
  const [financeLoaded, setFinanceLoaded] = useState(false);
  const reminderRestoreStarted = useRef(false);
  const previousCategorySpendRef = useRef<Record<string, number> | null>(null);
  const categoryBudgetAlertsRef = useRef<Set<string>>(new Set());

  const [financeModalVisible, setFinanceModalVisible] = useState(false);
  const [monthlyReportVisible, setMonthlyReportVisible] = useState(false);
  const [reportMonthKey, setReportMonthKey] = useState(getLocalDateString().slice(0, 7));
  const [pendingBillsModalVisible, setPendingBillsModalVisible] = useState(false);
  const [incomeModalVisible, setIncomeModalVisible] = useState(false);
  const [editingIncomeId, setEditingIncomeId] = useState<string | null>(null);
  const [billModalVisible, setBillModalVisible] = useState(false);
  const [editingBillId, setEditingBillId] = useState<string | null>(null);
  const [reminderModalVisible, setReminderModalVisible] = useState(false);
  const [isSavingReminder, setIsSavingReminder] = useState(false);
  const [billReminderModalVisible, setBillReminderModalVisible] = useState(false);
  const [isSavingBillReminder, setIsSavingBillReminder] = useState(false);
  const [budgetModalVisible, setBudgetModalVisible] = useState(false);
  const [categoryBudgetModalVisible, setCategoryBudgetModalVisible] = useState(false);
  const [categoryBudgetDraft, setCategoryBudgetDraft] = useState<Record<string, string>>({});

  const [editingExpenseId, setEditingExpenseId] = useState<string | null>(null);
  const [expenseAmount, setExpenseAmount] = useState('');
  const [expenseCategory, setExpenseCategory] = useState<string>('Food');
  const [expenseDescription, setExpenseDescription] = useState('');
  const [expenseDate, setExpenseDate] = useState(getLocalDateString());

  const [incomeAmount, setIncomeAmount] = useState('');
  const [incomeSource, setIncomeSource] = useState('Salary');
  const [incomeDescription, setIncomeDescription] = useState('');
  const [incomeDate, setIncomeDate] = useState(getLocalDateString());

  const [billTitle, setBillTitle] = useState('');
  const [billProvider, setBillProvider] = useState('');
  const [billAmount, setBillAmount] = useState('');
  const [billDueDate, setBillDueDate] = useState('');
  const [billNotes, setBillNotes] = useState('');

  const [reminderTitle, setReminderTitle] = useState('');
  const [reminderDate, setReminderDate] = useState(getLocalDateString());
  const [reminderTime, setReminderTime] = useState('09:00');
  const [showReminderTimePicker, setShowReminderTimePicker] = useState(false);
  const [billReminderTime, setBillReminderTime] = useState('09:00');
  const [billReminderDueDate, setBillReminderDueDate] = useState(getLocalDateString());
  const [billReminderAmount, setBillReminderAmount] = useState('');
  const [showBillReminderDatePicker, setShowBillReminderDatePicker] = useState(false);
  const [showBillReminderTimePicker, setShowBillReminderTimePicker] = useState(false);
  const [installPromptEvent, setInstallPromptEvent] = useState<any>(null);
  const [isPwaInstalled, setIsPwaInstalled] = useState(false);
  const [billRepeatPreset, setBillRepeatPreset] = useState<BillRepeatPreset>('once');
  const [billCustomRepeatEvery, setBillCustomRepeatEvery] = useState('3');
  const [billCustomRepeatUnit, setBillCustomRepeatUnit] = useState<RepeatUnit>('month');
  const [pendingBillDocument, setPendingBillDocument] = useState<DocumentItem | null>(null);
  const [savedBillDocumentPrompt, setSavedBillDocumentPrompt] = useState<DocumentItem | null>(null);
  const [reminderNotes, setReminderNotes] = useState('');
  const [budgetInput, setBudgetInput] = useState(String(DEFAULT_MONTHLY_BUDGET));

  // PWA installation: use the browser's native install prompt when available.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    // Expo web builds copy the public folder to the site root.
    let manifestLink = document.querySelector('link[rel="manifest"]') as HTMLLinkElement | null;
    if (!manifestLink) {
      manifestLink = document.createElement('link');
      manifestLink.rel = 'manifest';
      manifestLink.href = '/manifest.json';
      document.head.appendChild(manifestLink);
    }
    let themeMeta = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
    if (!themeMeta) {
      themeMeta = document.createElement('meta');
      themeMeta.name = 'theme-color';
      document.head.appendChild(themeMeta);
    }
    themeMeta.content = '#7054E8';
    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker.register('/sw.js').catch(error => {
        console.log('PWA SERVICE WORKER REGISTRATION ERROR:', error);
      });
    }

    const standalone = window.matchMedia?.('(display-mode: standalone)').matches ||
      Boolean((navigator as any).standalone);
    setIsPwaInstalled(standalone);

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPromptEvent(event as any);
    };
    const handleInstalled = () => {
      setIsPwaInstalled(true);
      setInstallPromptEvent(null);
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  const installLifeNestPwa = async () => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    if (isPwaInstalled) {
      window.alert('LifeNest is already installed on this device.');
      return;
    }
    if (installPromptEvent) {
      try {
        await installPromptEvent.prompt();
        const choice = await installPromptEvent.userChoice;
        if (choice?.outcome === 'accepted') setIsPwaInstalled(true);
      } catch (error) {
        console.log('PWA INSTALL PROMPT ERROR:', error);
      } finally {
        setInstallPromptEvent(null);
      }
      return;
    }
    window.alert(
      'To add LifeNest to your Home Screen:\\n\\n' +
      'Chrome on computer: use the Install icon in the address bar, or open the ⋮ menu and choose Install LifeNest.\\n\\n' +
      'Chrome on phone: open the ⋮ menu and choose Add to Home screen or Install app.\\n\\n' +
      'If this option is missing, open the secure HTTPS website in Chrome and try again.'
    );
  };

  // Load all account data together, after migrating legacy local data to the first account.
  useEffect(() => {
    let cancelled = false;

    const loadAccountData = async () => {
      if (!userId || !userStorageKeys) {
        setLoading(false);
        return;
      }

      try {
        const keyPairs = [
          [EXPENSE_STORAGE_KEY, userStorageKeys.expenses],
          [INCOME_STORAGE_KEY, userStorageKeys.incomes],
          [BILL_STORAGE_KEY, userStorageKeys.bills],
          [REMINDER_STORAGE_KEY, userStorageKeys.reminders],
          [BUDGET_STORAGE_KEY, userStorageKeys.monthlyBudget],
          [CATEGORY_BUDGET_STORAGE_KEY, userStorageKeys.categoryBudgets],
          [STORAGE_KEY, userStorageKeys.documents],
          [CATEGORY_STORAGE_KEY, userStorageKeys.categories],
        ] as const;

        const legacyOwner = await AsyncStorage.getItem(LEGACY_OWNER_KEY);

        // Only the first account claims the old, unscoped data.
        // The owner marker is written after every copy succeeds, so an interrupted
        // migration can safely be retried when this same account opens the app again.
        if (legacyOwner === null) {
          for (const [legacyKey, accountKey] of keyPairs) {
            const existingAccountData = await AsyncStorage.getItem(accountKey);
            if (existingAccountData === null) {
              const legacyData = await AsyncStorage.getItem(legacyKey);
              if (legacyData !== null) {
                await AsyncStorage.setItem(accountKey, legacyData);
              }
            }
          }
          await AsyncStorage.setItem(LEGACY_OWNER_KEY, userId);
        }

        // Bring this account's Firestore finance records into local storage before
        // reading the arrays into React state. Offline failures are non-fatal:
        // local data remains available and queued cloud changes retry next time.
        try {
          await migrateLocalDataToFirestore(userId);
await migrateLocalDocumentsToFirestore(userId);
        } catch (error) {
          console.warn('FIRESTORE FIRST-TIME MIGRATION DEFERRED:', error);
        }
        try {
          await flushPendingCloudChanges(userId);
        } catch (error) {
          console.warn('FIRESTORE PENDING SYNC DEFERRED:', error);
        }
        try {
          await downloadCloudDataToLocal(userId);
        } catch (error) {
          console.warn('FIRESTORE DOWNLOAD DEFERRED; USING LOCAL DATA:', error);
        }

        // Never read another account's data or the old unscoped keys after migration.
        const entries = await AsyncStorage.multiGet(
          keyPairs.map(([, accountKey]) => accountKey)
        );
        if (cancelled) return;

        const stored = new Map(entries);
        const readArray = <T,>(key: string): T[] => {
          try {
            const raw = stored.get(key);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
          } catch {
            return [];
          }
        };

        const validExpenses = readArray<ExpenseItem>(userStorageKeys.expenses).filter(item =>
          item && typeof item.id === 'string' &&
          Number.isFinite(Number(item.amount)) && typeof item.date === 'string'
        );
        const validIncomes = readArray<IncomeItem>(userStorageKeys.incomes).filter(item =>
          item && typeof item.id === 'string' &&
          Number.isFinite(Number(item.amount)) && typeof item.date === 'string'
        );
        const validBills = readArray<any>(userStorageKeys.bills)
          .filter(item => item && typeof item.id === 'string' && typeof item.title === 'string' && Number.isFinite(Number(item.amount)))
          .map(item => ({
            ...item,
            amount: Number(item.amount),
            status: String(item.status || 'pending').toLowerCase() === 'paid' ? 'paid' : 'pending',
            dueDate: item.dueDate ? (normalizeDateInput(String(item.dueDate)) || null) : null,
          } as BillItem));
        const validReminders = readArray<ReminderItem>(userStorageKeys.reminders)
          .filter(item => item && typeof item.id === 'string' &&
            typeof item.title === 'string' && typeof item.dueDate === 'string')
          .map(item => ({ ...item, dueTime: item.dueTime || '09:00' }));

        const savedDocuments = stored.get(userStorageKeys.documents);
        let validDocuments: DocumentItem[] = [];
        if (savedDocuments) {
          try {
            const parsedDocuments = JSON.parse(savedDocuments);
            if (Array.isArray(parsedDocuments)) {
              validDocuments = parsedDocuments
                // Browser documents live in IndexedDB, not in Expo's native file system.
                // Keep their metadata on web and check native file paths only on native platforms.
                .filter(doc => doc && typeof doc.uri === 'string' && (
                  Platform.OS === 'web' || new File(doc.uri).exists
                ))
                .map(doc => ({
                  ...doc,
                  aiAnalysis: doc.aiAnalysis ? normalizeAnalysis(doc.aiAnalysis) : undefined,
                }));
            }
          } catch (error) {
            console.log('DOCUMENT LOAD ERROR:', error);
          }
        }

        const savedCategories = stored.get(userStorageKeys.categories);
        let loadedCategoryTree = DEFAULT_CATEGORY_TREE;
        if (savedCategories) {
          try {
            loadedCategoryTree = normalizeCategoryTree(JSON.parse(savedCategories));
          } catch (error) {
            console.log('CATEGORY LOAD ERROR:', error);
          }
        }

        let validCategoryBudgets: Record<string, number> = {};
        const savedCategoryBudgets = stored.get(userStorageKeys.categoryBudgets);
        if (savedCategoryBudgets) {
          try {
            const parsed = JSON.parse(savedCategoryBudgets);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              Object.entries(parsed as Record<string, unknown>).forEach(([category, value]) => {
                const amount = Number(value);
                if (category.trim() && Number.isFinite(amount) && amount > 0) {
                  validCategoryBudgets[category] = amount;
                }
              });
            }
          } catch (error) {
            console.log('CATEGORY BUDGET LOAD ERROR:', error);
          }
        }

        const savedBudgetRaw = stored.get(userStorageKeys.monthlyBudget);
        const savedBudget = savedBudgetRaw === null || savedBudgetRaw === undefined
          ? DEFAULT_MONTHLY_BUDGET
          : Number(savedBudgetRaw);

        if (cancelled) return;

        setExpenses(validExpenses);
        setIncomes(validIncomes);
        setBills(validBills);
        setReminders(validReminders);
     
const obsoleteDocumentIds = new Set([
  'document-electricity-bill-mxx2nt3f',
  'document-project-concept-ecosystem-architecture-econex-ai-mxw9s1jt',
  'document-electricity-bill-mxw0xlel',
  'document-electricity-bill-mxw0hhoh',
]);

const obsoleteDocuments = validDocuments.filter(doc =>
  obsoleteDocumentIds.has(doc.id)
);

for (const doc of obsoleteDocuments) {
  if (userId) {
    await deleteCloudRecord(userId, 'documents', doc.id);
  }

  if (doc.webFileId) {
    try {
      await deleteWebDocumentFile(doc.webFileId);
    } catch (error) {
      console.warn('LOCAL DOCUMENT FILE DELETE ERROR:', error);
    }

    if (userId) {
      const { error } = await supabase.storage
        .from('lifenest-documents')
        .remove([`users/${userId}/documents/${doc.webFileId}`]);

      if (error) {
        console.warn('CLOUD DOCUMENT FILE DELETE ERROR:', error);
      }
    }
  }
}

validDocuments = validDocuments.filter(
  doc => !obsoleteDocumentIds.has(doc.id)
);

        console.log(
  'DOCUMENT SYNC DIAGNOSTIC:',
  JSON.stringify({
    total: validDocuments.length,
    documents: validDocuments.map(doc => ({
      id: doc.id,
      title: doc.title,
      category: doc.category,
      subcategory: doc.subcategory,
      webFileId: doc.webFileId,
    })),
  }, null, 2)
);
        setDocuments(validDocuments);
        setCategoryTree(loadedCategoryTree);
        setCategoryBudgets(validCategoryBudgets);

        if (Number.isFinite(savedBudget) && savedBudget > 0) {
          setMonthlyBudget(savedBudget);
          setBudgetInput(String(savedBudget));
        } else {
          setMonthlyBudget(DEFAULT_MONTHLY_BUDGET);
          setBudgetInput(String(DEFAULT_MONTHLY_BUDGET));
        }

        // Persist cleaned document metadata only in this account's storage.
        await AsyncStorage.setItem(userStorageKeys.documents, JSON.stringify(validDocuments));
        setFinanceLoaded(true);
      } catch (error) {
        console.log('ACCOUNT DATA LOAD ERROR:', error);
        Alert.alert('Error', 'LifeNest could not load your saved data. Please restart the app and try again.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    // Clear the previous account's in-memory data immediately during an account switch.
    // This synchronous reset is intentional to prevent cross-account data flashing.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFinanceLoaded(false);
    setLoading(true);
    setExpenses([]);
    setIncomes([]);
    setBills([]);
    setReminders([]);
    setDocuments([]);
    setCategoryTree(DEFAULT_CATEGORY_TREE);
    setCategoryBudgets({});
    setMonthlyBudget(DEFAULT_MONTHLY_BUDGET);
    setBudgetInput(String(DEFAULT_MONTHLY_BUDGET));
    reminderRestoreStarted.current = false;
    previousCategorySpendRef.current = null;
    categoryBudgetAlertsRef.current.clear();
    void loadAccountData();

    return () => {
      cancelled = true;
    };
  }, [userId, userStorageKeys]);


  // Restore OS notifications for saved reminders after the app is reopened.
  useEffect(() => {
    if (!financeLoaded || reminderRestoreStarted.current) return;
    reminderRestoreStarted.current = true;
    let cancelled = false;
    const restoreNotifications = async () => {
      const restoredReminders = new Map<string, ReminderItem>();
      for (const reminder of reminders) {
        if (cancelled || reminder.completed) continue;
        try {
          if (reminder.repeatEvery && reminder.repeatUnit) {
            // Advance past occurrences and rebuild the next 12 notifications on app launch.
            const refreshed = await refreshRecurringReminder(reminder, Platform.OS !== 'web');
            if (refreshed.notificationIds?.length) restoredReminders.set(reminder.id, refreshed);
          } else if ((Platform.OS === 'web' || !reminder.notificationId) &&
            combineReminderDateTime(reminder.dueDate, reminder.dueTime || '09:00').getTime() > Date.now()) {
            const notificationId = await scheduleReminderNotification(reminder, Platform.OS !== 'web');
            if (notificationId) restoredReminders.set(reminder.id, { ...reminder, notificationId });
          }
        } catch (error) {
          console.log('REMINDER NOTIFICATION RESTORE ERROR:', error);
        }
      }
      if (!cancelled && restoredReminders.size > 0) {
        restoredReminders.forEach(reminder => syncFinanceSave('reminders', reminder));
        setReminders(previous => previous.map(item => restoredReminders.get(item.id) || item));
      }
    };
    restoreNotifications();
    return () => { cancelled = true; };
  }, [financeLoaded, reminders, syncFinanceSave]);

  // Refresh the rolling queue whenever LifeNest returns to the foreground.
  useEffect(() => {
    if (!financeLoaded || Platform.OS === 'web') return;
    const subscription = AppState.addEventListener('change', nextState => {
      if (nextState !== 'active') return;
      void (async () => {
        for (const reminder of reminders) {
          if (reminder.completed || !reminder.repeatEvery || !reminder.repeatUnit) continue;
          try {
            const refreshed = await refreshRecurringReminder(reminder);
            setReminders(previous => previous.map(item => item.id === reminder.id ? refreshed : item));
            syncFinanceSave('reminders', refreshed);
          } catch (error) {
            console.log('RECURRING REMINDER REFRESH ERROR:', error);
          }
        }
      })();
    });
    return () => subscription.remove();
  }, [financeLoaded, reminders, syncFinanceSave]);

  // If a recurring reminder fires while LifeNest is open, advance its displayed due date and refill the queue.
  useEffect(() => {
    if (!financeLoaded || Platform.OS === 'web') return;
    const subscription = Notifications.addNotificationReceivedListener(notification => {
      const reminderId = notification.request.content.data?.reminderId;
      if (typeof reminderId !== 'string') return;
      const reminder = reminders.find(item => item.id === reminderId);
      if (!reminder || reminder.completed || !reminder.repeatEvery || !reminder.repeatUnit) return;
      void refreshRecurringReminder(reminder).then(refreshed => {
        setReminders(previous => previous.map(item => item.id === reminderId ? refreshed : item));
        syncFinanceSave('reminders', refreshed);
      }).catch(error => console.log('RECURRING NOTIFICATION ADVANCE ERROR:', error));
    });
    return () => subscription.remove();
  }, [financeLoaded, reminders, syncFinanceSave]);

  // Save finance data only inside the currently signed-in account's storage.
  useEffect(() => {
    if (!financeLoaded || !userId || !userStorageKeys) return;

    AsyncStorage.multiSet([
      [userStorageKeys.expenses, JSON.stringify(expenses)],
      [userStorageKeys.incomes, JSON.stringify(incomes)],
      [userStorageKeys.bills, JSON.stringify(bills)],
      [userStorageKeys.reminders, JSON.stringify(reminders)],
      [userStorageKeys.monthlyBudget, String(monthlyBudget)],
      [userStorageKeys.categoryBudgets, JSON.stringify(categoryBudgets)],
    ]).catch(error => console.log('FINANCE SAVE ERROR:', error));
  }, [expenses, incomes, bills, reminders, monthlyBudget, categoryBudgets, financeLoaded, userId, userStorageKeys]);

  // Alert once when a category crosses 80% or 100% of its monthly limit.
  useEffect(() => {
    if (!financeLoaded) return;
    const monthKey = getLocalDateString().slice(0, 7);
    const currentSpend: Record<string, number> = {};
    expenses.filter(item => isSameMonth(item.date, monthKey)).forEach(item => {
      currentSpend[item.category] = (currentSpend[item.category] || 0) + Number(item.amount || 0);
    });
    const previousSpend = previousCategorySpendRef.current;
    if (previousSpend === null) {
      previousCategorySpendRef.current = currentSpend;
      return;
    }
    const newlyCrossed: string[] = [];
    (Object.entries(categoryBudgets) as [string, number][]).forEach(([category, limit]) => {
      if (!limit) return;
      const before = previousSpend[category] || 0;
      const now = currentSpend[category] || 0;
      if (now <= before) return;
      const eightyKey = `${monthKey}:${category}:80`;
      const fullKey = `${monthKey}:${category}:100`;
      if (before < limit * 0.8 && now >= limit * 0.8) {
        if (!categoryBudgetAlertsRef.current.has(eightyKey)) {
          categoryBudgetAlertsRef.current.add(eightyKey);
          newlyCrossed.push(`${category}: ${formatINR(now)} of ${formatINR(limit)} used (80% reached).`);
        }
      }
      if (before < limit && now >= limit) {
        if (!categoryBudgetAlertsRef.current.has(fullKey)) {
          categoryBudgetAlertsRef.current.add(fullKey);
          newlyCrossed.push(`${category}: ${formatINR(now)} spent against ${formatINR(limit)} (limit exceeded).`);
        }
      }
    });
    previousCategorySpendRef.current = currentSpend;
    if (newlyCrossed.length) {
      Alert.alert('Category budget alert', newlyCrossed.join('\n'));
    }
  }, [expenses, categoryBudgets, financeLoaded]);

  const persistCategoryTree = async (updated: CategoryItem[]) => {
    if (!userStorageKeys || !financeLoaded) return;
    await AsyncStorage.setItem(userStorageKeys.categories, JSON.stringify(updated));
    setCategoryTree(updated);
  };

  const confirmLocalAction = (title: string, message: string): Promise<boolean> => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      return Promise.resolve(window.confirm(`${title}\n\n${message}`));
    }
    return new Promise(resolve => {
      Alert.alert(title, message, [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Delete', style: 'destructive', onPress: () => resolve(true) },
      ]);
    });
  };

  const saveDocuments = async (updated: DocumentItem[]) => {
  if (!userStorageKeys || !financeLoaded) return;

  await AsyncStorage.setItem(
    userStorageKeys.documents,
    JSON.stringify(updated),
  );

  setDocuments(updated);

  if (userId) {
    for (const document of updated) {
      await saveCloudRecord(userId, 'documents', document);
    }
  }
};

  const deleteCustomCategory = async (category: CategoryItem) => {
    if (!category.isCustom) return;
    const affectedCount = documents.filter(doc => doc.category?.toLowerCase() === category.name.toLowerCase()).length;
    const confirmed = await confirmLocalAction(
      'Delete custom category?',
      `Delete "${category.name}"?${affectedCount ? ` ${affectedCount} document(s) in this category will be moved to Other.` : ''} This cannot be undone.`,
    );
    if (!confirmed) return;

    const otherCategory = DEFAULT_CATEGORY_TREE.find(item => item.name.toLowerCase() === 'other');
    const updatedDocuments = documents.map(doc => {
      if (doc.category?.toLowerCase() !== category.name.toLowerCase()) return doc;
      return {
        ...doc, category: 'Other', categoryId: otherCategory?.id,
        subcategory: undefined, subcategoryId: undefined,
        aiAnalysis: doc.aiAnalysis ? { ...doc.aiAnalysis, category: 'Other', subcategory: null } : undefined,
      };
    });
    if (affectedCount) await saveDocuments(updatedDocuments);
    await persistCategoryTree(categoryTree.filter(item => item.id !== category.id));
    setCategoryBudgets(previous => {
      const next = { ...previous };
      delete next[category.name];
      return next;
    });
    if (selectedCategory?.toLowerCase() === category.name.toLowerCase()) {
      setSelectedCategory(null);
      setSelectedSubcategory(null);
    }
    Alert.alert('Category deleted', affectedCount ? 'Its documents were moved to Other.' : 'The custom category was deleted.');
  };

  const deleteCustomSubcategory = async (category: CategoryItem, subcategory: SubcategoryItem) => {
    if (!subcategory.isCustom) return;
    const affectedCount = documents.filter(doc =>
      doc.category?.toLowerCase() === category.name.toLowerCase() &&
      doc.subcategory?.toLowerCase() === subcategory.name.toLowerCase()
    ).length;
    const confirmed = await confirmLocalAction(
      'Delete custom subcategory?',
      `Delete "${subcategory.name}" from ${category.name}?${affectedCount ? ` ${affectedCount} document(s) will remain in ${category.name} without a subcategory.` : ''} This cannot be undone.`,
    );
    if (!confirmed) return;

    const updatedDocuments = documents.map(doc => {
      if (doc.category?.toLowerCase() !== category.name.toLowerCase() ||
          doc.subcategory?.toLowerCase() !== subcategory.name.toLowerCase()) return doc;
      return {
        ...doc, subcategory: undefined, subcategoryId: undefined,
        aiAnalysis: doc.aiAnalysis ? { ...doc.aiAnalysis, subcategory: null } : undefined,
      };
    });
    if (affectedCount) await saveDocuments(updatedDocuments);
    const updatedTree = categoryTree.map(item => item.id === category.id
      ? { ...item, subcategories: item.subcategories.filter(entry => entry.id !== subcategory.id) }
      : item
    );
    await persistCategoryTree(updatedTree);
    if (selectedCategory?.toLowerCase() === category.name.toLowerCase() &&
        selectedSubcategory?.toLowerCase() === subcategory.name.toLowerCase()) {
      setSelectedSubcategory(null);
    }
    Alert.alert('Subcategory deleted', affectedCount ? 'Its documents remain in the main category.' : 'The custom subcategory was deleted.');
  };

  const getCategoryByName = (name: string, tree = categoryTree) =>
    tree.find(item => item.name.trim().toLowerCase() === name.trim().toLowerCase());

  const getSubcategoryByName = (category: CategoryItem, name: string) =>
    category.subcategories.find(item => item.name.trim().toLowerCase() === name.trim().toLowerCase());

  const addDocument = () => setSourceModalVisible(true);

  const openNameModal = (document: PendingDocument) => {
    setPendingDocument(document);
    setDocumentName(document.aiAnalysis?.title || document.title);
    setNameModalVisible(true);
  };

  const processWebDocumentOCR = async (pending: PendingDocument, file: Blob & { name?: string; type: string }) => {
    setPendingDocument(pending);
    setExtractedText('');
    setOcrLoading(true);
    setOcrModalVisible(true);

    try {
      const mimeType = getWebDocumentMimeType(file);
      const supportedType = mimeType === 'application/pdf' ||
        ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'].includes(mimeType);
      if (!supportedType) {
        throw new Error('Please upload a PDF, JPG, PNG, WEBP, or HEIC document.');
      }
      if (file.size > 10 * 1024 * 1024) {
        throw new Error('This document is larger than 10 MB. Please choose a smaller file.');
      }

      const base64Data = await readBlobAsBase64(file);
      const response = await fetch(`${API_BASE_URL}/api/extract-document-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileBase64: base64Data,
          mimeType,
          fileName: file.name || pending.title,
        }),
      });

      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`Document text extraction failed (${response.status}): ${errorBody}`);
      }

      const result = await response.json();
      const text = typeof result.extractedText === 'string' ? result.extractedText.trim() : '';
      if (result.status !== 'success' || !text) {
        throw new Error('No readable text was found. Try a clearer scan or a different document.');
      }

      const layout: OCRPageLayout[] = [{ text, blocks: [] }];
      setPendingDocument({ ...pending, mimeType, extractedText: text, ocrLayout: layout });
      setExtractedText(text);
    } catch (error) {
      console.error('WEB DOCUMENT OCR ERROR:', error);
      setOcrModalVisible(false);
      Alert.alert(
        'Text extraction failed',
        error instanceof Error ? error.message : 'LifeNest could not read this document. You can still save it manually.'
      );
      openNameModal(pending);
    } finally {
      setOcrLoading(false);
    }
  };

  const processDocumentOCR = async (document: PendingDocument, imageUris: string[]) => {
    setPendingDocument(document);
    setExtractedText('');
    setOcrLoading(true);
    setOcrModalVisible(true);

    try {
      const extractedPages: OCRPageLayout[] = [];
      for (const imageUri of imageUris) {
        const result = await recognizeText(imageUri);
        extractedPages.push({
          text: result.text || '',
          blocks: result.blocks || [],
        });
      }

      const text = extractedPages
        .map(page => page.text.trim())
        .filter(Boolean)
        .join('\n\n');

      setPendingDocument({ ...document, extractedText: text, ocrLayout: extractedPages });
      setExtractedText(text);
    } catch (error) {
      console.log('OCR ERROR:', error);
      setOcrModalVisible(false);
      Alert.alert(
        'OCR unavailable',
        'Text extraction failed. You can still save your original document.'
      );
      openNameModal(document);
    } finally {
      setOcrLoading(false);
    }
  };

  const analyzeDocumentWithGemini = async (
    text: string,
    layout: OCRPageLayout[]
  ): Promise<DocumentAnalysis | null> => {
    try {
      setAiLoading(true);
      console.log("GEMINI: Starting request to", API_BASE_URL);
      const response = await fetch(`${API_BASE_URL}/api/analyze-document`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          extractedText: text,
          ocrLayout: layout,
          availableCategories: categoryTree.map(category => ({
            name: category.name,
            subcategories: category.subcategories.map(subcategory => subcategory.name),
          })),
        }),
      });

      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`Backend error ${response.status}: ${errorBody}`);
      }

      const result = await response.json();
      if (result.status !== 'success' || !result.analysis) {
        throw new Error('Invalid analysis response');
      }

      const analysis = normalizeAnalysis(result.analysis);
      setAiAnalysis(analysis);
      return analysis;
    } catch (error) {
      console.log("GEMINI: Actual error:", String(error));
      console.error('Gemini analysis failed:', error);
      Alert.alert(
        'AI Analysis Failed',
        'Your document is still available. You can continue manually.'
      );
      return null;
    } finally {
      setAiLoading(false);
    }
  };

  const continueFromOCR = async () => {
    if (!pendingDocument) return;
    const cleanedText = extractedText.trim();
    setOcrModalVisible(false);

    const analysis = cleanedText
      ? await analyzeDocumentWithGemini(cleanedText, pendingDocument.ocrLayout ?? [])
      : null;

    const updatedDocument: PendingDocument = {
      ...pendingDocument,
      extractedText: cleanedText,
      ...(analysis ? { aiAnalysis: analysis } : {}),
    };

    setPendingDocument(updatedDocument);
    if (analysis) {
      setAiAnalysis(analysis);
      setAiReviewVisible(true);
    } else {
      openNameModal(updatedDocument);
    }
  };

  const continueToCategory = () => {
    if (!documentName.trim()) {
      Alert.alert('Document name required', 'Please enter a name for your document.');
      return;
    }

    setNameModalVisible(false);
    setFinalCategoryName(
      pendingDocument?.aiAnalysis?.category || selectedCategory || ''
    );
    setFinalSubcategoryName(
      pendingDocument?.aiAnalysis?.subcategory || selectedSubcategory || ''
    );
    setCategoryModalVisible(true);
  };

 
const pickDocument = async () => {
    setSourceModalVisible(false);

    if (Platform.OS === 'web') {
      try {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.pdf,image/*,application/pdf';
        input.onchange = async () => {
          const selected = input.files?.[0];
          if (!selected) return;

          try {
            const webFileId = makeUniqueId('webfile', selected.name || 'document');
            await saveWebDocumentFile(webFileId, selected);
            if (userId) {
  const storagePath = `users/${userId}/documents/${webFileId}`;

  const { error: uploadError } = await supabase.storage
    .from('lifenest-documents')
    .upload(storagePath, selected, {
      contentType: getWebDocumentMimeType(selected),
      upsert: true,
    });

  if (uploadError) {
    console.log('SUPABASE DOCUMENT UPLOAD ERROR:', uploadError);
    Alert.alert('Cloud Upload Error', uploadError.message);
  } else {
    console.log('DOCUMENT UPLOADED TO SUPABASE:', storagePath);
  }
}
            const pending: PendingDocument = {
              uri: `web:${webFileId}`,
              webFileId,
              title: selected.name || 'Uploaded document',
              mimeType: getWebDocumentMimeType(selected),
              detail: `${(selected.size / 1024).toFixed(1)} KB`,
            };
            await processWebDocumentOCR(pending, selected);
          } catch (error) {
            console.log('WEB DOCUMENT UPLOAD ERROR:', error);
            Alert.alert('Upload Error', error instanceof Error ? error.message : String(error));
          }
        };
        input.click();
      } catch (error) {
        console.log('WEB DOCUMENT PICK ERROR:', error);
        Alert.alert('Upload Error', error instanceof Error ? error.message : String(error));
      }
      return;
    }

    try {
      const result = await File.pickFileAsync({ mimeTypes: '*/*' });
      if (result.canceled) return;

      const selected = result.result;
      const pending: PendingDocument = {
        uri: selected.uri,
        title: selected.name || 'Uploaded document',
        mimeType: selected.type || 'application/octet-stream',
        detail: selected.size ? `${(selected.size / 1024).toFixed(1)} KB` : 'Uploaded file',
      };

      if (pending.mimeType.startsWith('image/')) {
        await processDocumentOCR(pending, [pending.uri]);
      } else {
        openNameModal(pending);
      }
    } catch (error) {
      console.log('DOCUMENT PICK ERROR:', error);
      Alert.alert('Upload Error', error instanceof Error ? error.message : String(error));
    }
  };

  const scanDocument = async () => {
    setSourceModalVisible(false);

    // On mobile browsers, use the device camera through the browser file input.
    // Native document scanning remains unchanged on Android/iOS.
    if (Platform.OS === 'web') {
      try {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.setAttribute('capture', 'environment');
        input.onchange = async () => {
          const selected = input.files?.[0];
          if (!selected) return;
          try {
            const webFileId = makeUniqueId('webscan', selected.name || 'scan');
            await saveWebDocumentFile(webFileId, selected);
            const pending: PendingDocument = {
              uri: `web:${webFileId}`,
              webFileId,
              title: selected.name || `Scanned document ${new Date().toLocaleDateString()}`,
              mimeType: getWebDocumentMimeType(selected),
              detail: `${(selected.size / 1024).toFixed(1)} KB · Camera capture`,
            };
            await processWebDocumentOCR(pending, selected);
          } catch (error) {
            console.log('WEB DOCUMENT SCAN ERROR:', error);
            Alert.alert('Scan Error', error instanceof Error ? error.message : String(error));
          }
        };
        input.click();
      } catch (error) {
        console.log('WEB DOCUMENT SCAN ERROR:', error);
        Alert.alert('Scan Error', error instanceof Error ? error.message : String(error));
      }
      return;
    }

    try {
      const result = await CameraView.scanDocumentAsync({ requestPdf: true });
      if (!result) return;

      const pageUris = (result.pages || []).filter(
        (page): page is string => typeof page === 'string'
      );
      const scanUri = result.pdfUri || pageUris[0];

      if (!scanUri) {
        Alert.alert('Scan Error', 'No scanned pages were returned.');
        return;
      }

      const pageCount = pageUris.length || 1;
      const pending: PendingDocument = {
        uri: scanUri,
        title: `Scanned document ${new Date().toLocaleDateString()}`,
        mimeType: result.pdfUri ? 'application/pdf' : 'image/jpeg',
        detail: `${pageCount} page${pageCount === 1 ? '' : 's'} scanned`,
      };

      if (pageUris.length > 0) {
        await processDocumentOCR(pending, pageUris);
      } else {
        Alert.alert(
          'OCR unavailable',
          'The scan did not return page images for text extraction. You can still save the PDF.'
        );
        openNameModal(pending);
      }
    } catch (error) {
      console.log('DOCUMENT SCAN ERROR:', error);
      Alert.alert('Scan Error', error instanceof Error ? error.message : String(error));
    }
  };

  const savePendingDocument = async () => {
    if (!pendingDocument) return;

    const requestedCategory = finalCategoryName.trim();
    const requestedSubcategory = finalSubcategoryName.trim();

    if (!requestedCategory) {
      Alert.alert('Category required', 'Choose or enter a main category.');
      return;
    }

    try {
      let updatedTree = [...categoryTree];
      let category = getCategoryByName(requestedCategory, updatedTree);

      if (!category) {
        category = {
          id: makeUniqueId('custom', requestedCategory),
          name: requestedCategory,
          icon: 'folder-outline',
          color: '#7054E8',
          background: '#F0ECFF',
          isCustom: true,
          subcategories: [],
        };
        updatedTree = [...updatedTree, category];
      }

      let subcategory: SubcategoryItem | undefined;
      if (requestedSubcategory) {
        subcategory = getSubcategoryByName(category, requestedSubcategory);
        if (!subcategory) {
          subcategory = {
            id: makeUniqueId(category.id, requestedSubcategory),
            name: requestedSubcategory,
            isCustom: true,
          };
          updatedTree = updatedTree.map(item =>
            item.id === category!.id
              ? { ...item, subcategories: [...item.subcategories, subcategory!] }
              : item
          );
          category = updatedTree.find(item => item.id === category!.id) || category;
        }
      }

      if (updatedTree !== categoryTree) {
        await persistCategoryTree(updatedTree);
      }

      const enteredName = documentName.trim();
      const id = makeUniqueId('document', enteredName);
      let savedUri = pendingDocument.uri;

      if (Platform.OS === 'web') {
        if (!pendingDocument.webFileId) {
          throw new Error('The selected browser file is missing. Please select it again.');
        }
        const storedFile = await getWebDocumentFile(pendingDocument.webFileId);
        if (!storedFile) {
          throw new Error('The selected file could not be found in browser storage. Please select it again.');
        }
        savedUri = `web:${pendingDocument.webFileId}`;
      } else {
        const rootFolder = new Directory(Paths.document, 'LifeNestDocuments');
        rootFolder.create({ idempotent: true, intermediates: true });

        // Stable IDs keep folder names consistent even if a display name changes later.
        const categoryFolder = new Directory(rootFolder, category.id);
        categoryFolder.create({ idempotent: true, intermediates: true });

        let destinationFolder: Directory = categoryFolder;
        if (subcategory) {
          const subcategoryFolder = new Directory(categoryFolder, subcategory.id);
          subcategoryFolder.create({ idempotent: true, intermediates: true });
          destinationFolder = subcategoryFolder;
        }

        const originalExtension = pendingDocument.title.match(/\.[a-z0-9]{1,8}$/i)?.[0] || '';
        const mimeExtension = pendingDocument.mimeType === 'application/pdf'
          ? '.pdf'
          : pendingDocument.mimeType.startsWith('image/')
            ? '.jpg'
            : '';
        const extension = originalExtension || mimeExtension;
        const nameWithoutExtension = enteredName.replace(/\.[a-z0-9]{1,8}$/i, '');
        const safeName = nameWithoutExtension.replace(/[^\w.-]/g, '_').replace(/_+/g, '_');
        const enteredExtension = enteredName.match(/\.[a-z0-9]{1,8}$/i)?.[0];
        const finalExtension = enteredExtension || extension;
        const fileName = `${id}_${safeName}${finalExtension}`;

        const destination = new File(destinationFolder, fileName);
        const source = new File(pendingDocument.uri);
        await source.copy(destination);
        savedUri = destination.uri;
      }

      const finalAnalysis = pendingDocument.aiAnalysis
        ? {
            ...pendingDocument.aiAnalysis,
            category: category.name,
            subcategory: subcategory?.name ?? null,
          }
        : undefined;

      const newDocument: DocumentItem = {
        id,
        title: enteredName,
        detail: pendingDocument.detail,
        mimeType: pendingDocument.mimeType,
        uri: savedUri,
        ...(pendingDocument.webFileId ? { webFileId: pendingDocument.webFileId } : {}),
        category: category.name,
        subcategory: subcategory?.name,
        categoryId: category.id,
        subcategoryId: subcategory?.id,
        extractedText: pendingDocument.extractedText || '',
        ocrLayout: pendingDocument.ocrLayout || [],
        aiAnalysis: finalAnalysis,
      };

      await saveDocuments([newDocument, ...documents]);
      setCategoryModalVisible(false);
      setPendingDocument(null);
      setDocumentName('');
      setExtractedText('');
      setAiAnalysis(null);
      setFinalCategoryName('');
      setFinalSubcategoryName('');

      const savedMessage = `"${enteredName}" has been saved in ${category.name}${subcategory ? ` → ${subcategory.name}` : ''}.`;
      if (category.name.trim().toLowerCase() === 'bills') {
        // Alert.alert button callbacks are not consistently supported on web.
        // Use an in-app modal so the Track Bill action is always visible.
        if (Platform.OS === 'web') {
          setSavedBillDocumentPrompt(newDocument);
        } else {
          Alert.alert('Document saved', savedMessage, [
            { text: 'Done', style: 'cancel' },
            { text: 'Track this bill', onPress: () => openBillReminderSetup(newDocument) },
          ]);
        }
      } else if (finalAnalysis?.expiryDate && normalizeDateInput(finalAnalysis.expiryDate)) {
        Alert.alert('Document saved', savedMessage, [
          { text: 'Done', style: 'cancel' },
          { text: 'Add expiry reminder', onPress: () => addExpiryReminderFromDocument(newDocument) },
        ]);
      } else if (finalAnalysis && category.name.trim().toLowerCase() === 'receipts' &&
          Number.isFinite(Number(finalAnalysis.amount)) && Number(finalAnalysis.amount) > 0) {
        Alert.alert('Document saved', savedMessage, [
          { text: 'Done', style: 'cancel' },
          { text: 'Record expense', onPress: () => addExpenseFromDocument(newDocument) },
        ]);
      } else {
        Alert.alert('Success', savedMessage);
      }
    } catch (error) {
      console.log('DOCUMENT SAVE ERROR:', error);
      Alert.alert('Save Error', error instanceof Error ? error.message : String(error));
    }
  };

  const cancelDocumentNaming = () => {
    if (Platform.OS === 'web' && pendingDocument?.webFileId) {
      void deleteWebDocumentFile(pendingDocument.webFileId).catch(error =>
        console.log('CANCEL WEB DOCUMENT CLEANUP ERROR:', error)
      );
    }
    setNameModalVisible(false);
    setPendingDocument(null);
    setDocumentName('');
    setExtractedText('');
    setAiAnalysis(null);
  };

  const cancelCategorySelection = () => {
    if (Platform.OS === 'web' && pendingDocument?.webFileId) {
      void deleteWebDocumentFile(pendingDocument.webFileId).catch(error =>
        console.log('CANCEL WEB DOCUMENT CLEANUP ERROR:', error)
      );
    }
    setCategoryModalVisible(false);
    setPendingDocument(null);
    setDocumentName('');
    setExtractedText('');
    setAiAnalysis(null);
    setFinalCategoryName('');
    setFinalSubcategoryName('');
  };

  const openDocument = async (doc: DocumentItem) => {
  if (Platform.OS === 'web') {
    const previewWindow = window.open('', '_blank');

    try {
      let blob = doc.webFileId
        ? await getWebDocumentFile(doc.webFileId)
        : null;

      // If the file is not on this device, download it from Supabase.
      if (!blob && doc.webFileId && userId) {
        const storagePath = `users/${userId}/documents/${doc.webFileId}`;

        const { data, error } = await supabase.storage
          .from('lifenest-documents')
          .download(storagePath);

        if (error) throw error;

        blob = data;
      }

      if (!blob) {
        previewWindow?.close();
        window.alert('File not found. This document may not have a cloud copy yet.');
        return;
      }

      const objectUrl = URL.createObjectURL(blob);

      if (previewWindow) {
        previewWindow.location.href = objectUrl;
      } else {
        const link = document.createElement('a');
        link.href = objectUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.click();
      }
    } catch (error) {
      previewWindow?.close();
      console.log('OPEN WEB DOCUMENT ERROR:', error);
      window.alert('Could not open this document. Please try again.');
    }

    return;
  }

  try {
    const file = new File(doc.uri);

    if (!file.exists) {
      Alert.alert('File not found', 'This document is no longer available.');
      return;
    }

    if (await File.canPreview(file)) {
      await File.preview(file, {
        title: doc.title,
        mimeType: doc.mimeType,
      });
    } else {
      Alert.alert('Preview unavailable', 'No compatible app can preview this document.');
    }
  } catch (error) {
    console.log('OPEN DOCUMENT ERROR:', error);
    Alert.alert('Error', 'Could not open this document.');
  }
};
  const deleteDocument = async (doc: DocumentItem) => {
    // React Native's Alert.alert confirmation buttons are not consistently
    // supported by browsers. Use the browser's native confirmation on the PWA.
    if (Platform.OS === 'web') {
      const confirmed = window.confirm(
        `Are you sure you want to delete "${doc.title}"? This action cannot be undone.`
      );
      if (!confirmed) return;

      try {
        if (!userStorageKeys || !financeLoaded) {
          throw new Error('Your account data is still loading. Please try again.');
        }

        // Remove the original file from this browser's IndexedDB, if it exists.
        // Older records without webFileId can still have their metadata removed.
        if (doc.webFileId) {
          await deleteWebDocumentFile(doc.webFileId);
        }

        const updatedDocuments = documents.filter(item => item.id !== doc.id);

// Delete the document metadata from Firestore.
if (userId) {
  await deleteCloudRecord(userId, 'documents', doc.id);
}

// Update local storage and remaining cloud records.
await saveDocuments(updatedDocuments);

// Delete the original file from Supabase Storage.
if (doc.webFileId && userId) {
  const { error } = await supabase.storage
    .from('lifenest-documents')
    .remove([`users/${userId}/documents/${doc.webFileId}`]);

  if (error) {
    console.warn('SUPABASE FILE DELETE ERROR:', error);
  }
}
        window.alert('Document deleted successfully.');
      } catch (error) {
        console.error('WEB DOCUMENT DELETE ERROR:', error);
        window.alert(
          error instanceof Error
            ? `Could not delete this document: ${error.message}`
            : 'Could not delete this document. Please try again.'
        );
      }
      return;
    }

    // Keep the native confirmation flow unchanged for non-web platforms.
    Alert.alert('Delete document?', `Are you sure you want to delete ${doc.title}?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            const file = new File(doc.uri);
            if (file.exists) await file.delete();
const updatedDocuments = documents.filter(item => item.id !== doc.id);

if (userId) {
  await deleteCloudRecord(userId, 'documents', doc.id);
}

await saveDocuments(updatedDocuments);
            Alert.alert('Deleted', 'Document removed successfully.');
          } catch (error) {
            console.error('DOCUMENT DELETE ERROR:', error);
            Alert.alert(
              'Error',
              error instanceof Error ? error.message : 'Could not delete this document.'
            );
          }
        },
      },
    ]);
  };

  const getCategoryCount = (categoryName: string) =>
    documents.filter(doc => doc.category?.toLowerCase() === categoryName.toLowerCase()).length;

  const getSubcategoryCount = (categoryName: string, subcategoryName: string) =>
    documents.filter(
      doc =>
        doc.category?.toLowerCase() === categoryName.toLowerCase() &&
        doc.subcategory?.toLowerCase() === subcategoryName.toLowerCase()
    ).length;

  const filteredDocuments = useMemo(() => {
    const query = search.trim().toLowerCase();
    return documents.filter(doc => {
      const matchesSearch =
        !query ||
        doc.title.toLowerCase().includes(query) ||
        (doc.category || '').toLowerCase().includes(query) ||
        (doc.subcategory || '').toLowerCase().includes(query);
      const matchesCategory =
        selectedCategory === null ||
        doc.category?.toLowerCase() === selectedCategory.toLowerCase();
      const matchesSubcategory =
        selectedSubcategory === null ||
        doc.subcategory?.toLowerCase() === selectedSubcategory.toLowerCase();
      return matchesSearch && matchesCategory && matchesSubcategory;
    });
  }, [documents, search, selectedCategory, selectedSubcategory]);

  const handleLogout = () => {
  Alert.alert(
    'Log Out',
    'Are you sure you want to log out of LifeNest?',
    [
      {
        text: 'Cancel',
        style: 'cancel',
      },
      {
        text: 'Log Out',
        style: 'destructive',
        onPress: async () => {
          try {
            await signOut(auth);
          } catch {
            Alert.alert(
              'Logout Failed',
              'Unable to log out. Please try again.',
            );
          }
        },
      },
    ],
  );
};

  const openCategoryEditor = () => {
    setNewCategoryName('');
    setCategoryEditorVisible(true);
  };

  const createCustomCategory = async () => {
    const name = newCategoryName.trim();
    if (!name) {
      Alert.alert('Name required', 'Enter a category name.');
      return;
    }
    if (categoryTree.some(item => item.name.toLowerCase() === name.toLowerCase())) {
      Alert.alert('Already exists', 'A category with this name already exists.');
      return;
    }

    const newCategory: CategoryItem = {
      id: makeUniqueId('custom', name),
      name,
      icon: 'folder-outline',
      color: '#7054E8',
      background: '#F0ECFF',
      isCustom: true,
      subcategories: [],
    };
    await persistCategoryTree([...categoryTree, newCategory]);
    setCategoryEditorVisible(false);
    setNewCategoryName('');
    Alert.alert('Category created', `${name} has been added to your categories.`);
  };

  const openSubcategoryEditor = (category: CategoryItem) => {
    setSubcategoryParentId(category.id);
    setNewSubcategoryName('');
    setSubcategoryEditorVisible(true);
  };

  const createCustomSubcategory = async () => {
    const name = newSubcategoryName.trim();
    if (!name || !subcategoryParentId) {
      Alert.alert('Name required', 'Enter a subcategory name.');
      return;
    }

    const parent = categoryTree.find(item => item.id === subcategoryParentId);
    if (!parent) return;

    if (parent.subcategories.some(item => item.name.toLowerCase() === name.toLowerCase())) {
      Alert.alert('Already exists', 'This subcategory already exists in this category.');
      return;
    }

    const newSubcategory: SubcategoryItem = {
      id: makeUniqueId(parent.id, name),
      name,
      isCustom: true,
    };
    const updated = categoryTree.map(item =>
      item.id === parent.id
        ? { ...item, subcategories: [...item.subcategories, newSubcategory] }
        : item
    );
    await persistCategoryTree(updated);
    setSubcategoryEditorVisible(false);
    setNewSubcategoryName('');
    setSubcategoryParentId(null);
    Alert.alert('Subcategory created', `${name} has been added under ${parent.name}.`);
  };

  const enableReminderNotifications = async () => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof Notification === 'undefined') {
      showReminderFeedback('Notifications unavailable', 'Browser notifications are available when LifeNest is opened as a website in a supported browser.');
      return;
    }
    if (!window.isSecureContext) {
      showReminderFeedback('Secure connection required', 'Open LifeNest using HTTPS (or localhost during development) before enabling browser notifications.');
      return;
    }
    try {
      const permission = Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
      if (permission !== 'granted') {
        showReminderFeedback('Notifications not enabled', 'Allow notifications for LifeNest in Chrome site settings, then tap Enable notifications again.');
        return;
      }

      // Register this browser with Firebase Cloud Messaging using its FID.
      // This is separate from the local timers restored below.
      const vapidKey = process.env.EXPO_PUBLIC_FIREBASE_VAPID_KEY;
      const signedInUser = auth.currentUser;
      if (!vapidKey || !signedInUser) {
        throw new Error('The push notification configuration or signed-in account is missing.');
      }
      if (!('serviceWorker' in navigator)) {
        throw new Error('This browser does not support service workers.');
      }

      const serviceWorkerRegistration = await navigator.serviceWorker.ready;
      const { getMessaging, isSupported, onRegistered, register } = await import('firebase/messaging');
      if (!(await isSupported())) {
        throw new Error('Firebase push messaging is not supported by this browser.');
      }
      const messaging = getMessaging();
      const idToken = await signedInUser.getIdToken();

      await new Promise<void>((resolve, reject) => {
        let completed = false;
        let unsubscribe: () => void = () => {};
        const timeoutId = setTimeout(() => {
          if (completed) return;
          completed = true;
          unsubscribe();
          reject(new Error('Firebase did not finish registering this browser in time.'));
        }, 20000);

        unsubscribe = onRegistered(messaging, async (fid) => {
          if (completed) return;
          try {
            const response = await fetch(`${API_BASE_URL}/api/push/register`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify({ fid }),
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) {
              throw new Error(result.message || `Device registration failed (${response.status}).`);
            }
            completed = true;
            clearTimeout(timeoutId);
            unsubscribe();
            resolve();
          } catch (error) {
            if (completed) return;
            completed = true;
            clearTimeout(timeoutId);
            unsubscribe();
            reject(error);
          }
        });

        void register(messaging, {
          vapidKey,
          serviceWorkerRegistration,
        }).catch((error) => {
          if (completed) return;
          completed = true;
          clearTimeout(timeoutId);
          unsubscribe();
          reject(error);
        });
      });

      let restored = 0;
      for (const reminder of reminders) {
        if (reminder.completed) continue;
        const due = combineReminderDateTime(reminder.dueDate, reminder.dueTime || '09:00');
        if (due.getTime() <= Date.now()) continue;
        await cancelReminderNotification(reminder);
        let updated: ReminderItem = reminder;
        if (reminder.repeatEvery && reminder.repeatUnit) {
          const ids = await scheduleRecurringReminderNotifications(reminder, 12, false);
          if (ids.length) updated = { ...reminder, notificationIds: ids, notificationId: undefined };
        } else {
          const id = await scheduleReminderNotification(reminder, false);
          if (id) updated = { ...reminder, notificationId: id };
        }
        if (updated.notificationId || updated.notificationIds?.length) {
          restored += 1;
          syncFinanceSave('reminders', updated);
          setReminders(previous => previous.map(item => item.id === updated.id ? updated : item));
        }
      }
      showReminderFeedback('Notifications enabled', `This browser is registered for LifeNest push notifications. LifeNest also restored ${restored} upcoming local reminder${restored === 1 ? '' : 's'}. Cloud scheduling and sending must be configured separately before reminders can arrive while Chrome is fully closed.`);
    } catch (error) {
      console.error('ENABLE WEB NOTIFICATIONS ERROR:', error);
      showReminderFeedback('Could not enable notifications', 'Please check Chrome site settings and try again.');
    }
  };

  const openNewReminder = () => {
    setReminderTitle('');
    setReminderDate(getLocalDateString());
    setReminderTime('09:00');
    setShowReminderTimePicker(false);
    setReminderNotes('');
    setReminderModalVisible(true);
  };

  const closeReminderModal = () => {
    setReminderModalVisible(false);
    setShowReminderTimePicker(false);
  };

  const showReminderFeedback = (title: string, message: string) => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.alert(`${title}\n\n${message}`);
    } else {
      Alert.alert(title, message);
    }
  };

  const updateAIField = (field: AIEditableField, value: string) => {
    setAiAnalysis(previous => {
      if (!previous) return previous;
      if (field === 'amount') {
        return {
          ...previous,
          amount: value.trim() === '' ? null : Number.isFinite(Number(value)) ? Number(value) : null,
        };
      }
      if (field === 'subcategory') {
        return { ...previous, subcategory: value.trim() || null };
      }
      if (field === 'category') {
        return { ...previous, category: value };
      }
      return { ...previous, [field]: value };
    });
  };

  const updateAICustomField = (index: number, value: string) => {
    setAiAnalysis(previous => {
      if (!previous) return previous;
      return {
        ...previous,
        customFields: (previous.customFields || []).map((field, fieldIndex) =>
          fieldIndex === index ? { ...field, value } : field
        ),
      };
    });
  };

  const updateAILineItem = (index: number, key: 'name' | 'amount' | 'date', value: string) => {
    setAiAnalysis(previous => {
      if (!previous) return previous;
      return {
        ...previous,
        lineItems: previous.lineItems.map((item, itemIndex) => {
          if (itemIndex !== index) return item;
          if (key === 'amount') {
            return { ...item, amount: value.trim() === '' ? null : Number(value) };
          }
          return { ...item, [key]: value };
        }),
      };
    });
  };

  const updateAIReminder = (index: number, value: string) => {
    setAiAnalysis(previous => {
      if (!previous) return previous;
      return {
        ...previous,
        reminders: previous.reminders.map((reminder, reminderIndex) =>
          reminderIndex === index ? value : reminder
        ),
      };
    });
  };

  const confirmAIReview = () => {
    if (!pendingDocument || !aiAnalysis) return;
    const updatedDocument: PendingDocument = {
      ...pendingDocument,
      title: aiAnalysis.title || pendingDocument.title,
      aiAnalysis: { ...aiAnalysis },
    };
    setPendingDocument(updatedDocument);
    setAiReviewVisible(false);
    openNameModal(updatedDocument);
  };

  const skipAIReview = () => {
    if (!pendingDocument || !aiAnalysis) return;
    // Keep the latest analysis state even when the user chooses to skip reviewing it.
    const updatedDocument: PendingDocument = {
      ...pendingDocument,
      aiAnalysis: { ...aiAnalysis },
    };
    setPendingDocument(updatedDocument);
    setAiReviewVisible(false);
    openNameModal(updatedDocument);
  };


  const resetExpenseForm = () => {
    setEditingExpenseId(null);
    setExpenseAmount('');
    setExpenseCategory('Food');
    setExpenseDescription('');
    setExpenseDate(getLocalDateString());
  };

  const openAddExpense = () => {
    resetExpenseForm();
    setExpenseModalVisible(true);
  };

  const openEditExpense = (expense: ExpenseItem) => {
    setEditingExpenseId(expense.id);
    setExpenseAmount(String(expense.amount));
    setExpenseCategory(expense.category);
    setExpenseDescription(expense.description);
    setExpenseDate(expense.date);
    setExpenseModalVisible(true);
  };

  
const saveExpense = () => {
  const amount = Number(expenseAmount);
  const normalizedDate = normalizeDateInput(expenseDate);

  if (!Number.isFinite(amount) || amount <= 0) {
    Alert.alert(
      'Valid amount required',
      'Enter an expense amount greater than zero.',
    );
    return;
  }

  if (!normalizedDate) {
    Alert.alert(
      'Date required',
      'Enter a valid date as YYYY-MM-DD or DD/MM/YYYY.',
    );
    return;
  }

  const existing = expenses.find(
    item => item.id === editingExpenseId,
  );

  const updatedExpense: ExpenseItem = {
    id: editingExpenseId || `expense-${Date.now()}`,
    amount,
    category: expenseCategory,
    description: expenseDescription.trim() || expenseCategory,
    date: normalizedDate,
    ...(existing?.sourceBillId
      ? { sourceBillId: existing.sourceBillId }
      : {}),
    ...(existing?.sourceDocumentId
      ? { sourceDocumentId: existing.sourceDocumentId }
      : {}),
    createdAt: existing?.createdAt || new Date().toISOString(),
  };

  // Save locally immediately.
  setExpenses(previous =>
    editingExpenseId
      ? previous.map(item =>
          item.id === editingExpenseId ? updatedExpense : item,
        )
      : [updatedExpense, ...previous],
  );

  syncFinanceSave('expenses', updatedExpense);

  setExpenseModalVisible(false);
  resetExpenseForm();

  Alert.alert(
    'Saved',
    editingExpenseId
      ? 'Expense updated.'
      : 'Expense added successfully.',
  );
};



const deleteExpense = (expense: ExpenseItem) => {
  const removeExpense = () => {
    setExpenses(previous =>
      previous.filter(item => item.id !== expense.id),
    );

    syncFinanceDelete('expenses', expense.id);

    if (Platform.OS === 'web') {
      window.alert('Expense removed from history.');
    } else {
      Alert.alert('Deleted', 'Expense removed from history.');
    }
  };

  if (Platform.OS === 'web') {
    const confirmed = window.confirm(
      `Remove "${expense.description}" from your expense history?`
    );

    if (!confirmed) return;

    removeExpense();
    return;
  }

  Alert.alert(
    'Delete expense?',
    `Remove "${expense.description}" from your expense history?`,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: removeExpense,
      },
    ],
  );
};



  const resetIncomeForm = () => {
    setEditingIncomeId(null);
    setIncomeAmount('');
    setIncomeSource('Salary');
    setIncomeDescription('');
    setIncomeDate(getLocalDateString());
  };

  const openEditIncome = (income: IncomeItem) => {
    setEditingIncomeId(income.id);
    setIncomeAmount(String(income.amount));
    setIncomeSource(income.source || 'Other');
    setIncomeDescription(income.description || '');
    setIncomeDate(income.date);
    setFinanceModalVisible(false);
    setIncomeModalVisible(true);
  };

  const saveIncome = () => {
    const amount = Number(incomeAmount);
    const normalizedDate = normalizeDateInput(incomeDate);
    if (!Number.isFinite(amount) || amount <= 0) {
      Alert.alert('Valid amount required', 'Enter an income amount greater than zero.');
      return;
    }
    if (!normalizedDate) {
      Alert.alert('Date required', 'Enter a valid date as YYYY-MM-DD or DD/MM/YYYY.');
      return;
    }
    const existing = incomes.find(item => item.id === editingIncomeId);
    const income: IncomeItem = {
      id: editingIncomeId || `income-${Date.now()}`, amount,
      source: incomeSource.trim() || 'Other',
      description: incomeDescription.trim(), date: normalizedDate,
      createdAt: existing?.createdAt || new Date().toISOString(),
    };
    setIncomes(previous => editingIncomeId
      ? previous.map(item => item.id === editingIncomeId ? income : item)
      : [income, ...previous]);
    syncFinanceSave('incomes', income);
    setIncomeModalVisible(false);
    resetIncomeForm();
    Alert.alert('Saved', editingIncomeId ? 'Income updated successfully.' : 'Income added successfully.');
  };


const deleteIncome = (income: IncomeItem) => {
  const removeIncome = () => {
    setIncomes(previous =>
      previous.filter(item => item.id !== income.id),
    );

    syncFinanceDelete('incomes', income.id);
  };

  if (Platform.OS === 'web') {
    const confirmed = window.confirm(
      `Remove ${formatINR(income.amount)} from income history?`
    );

    if (!confirmed) return;

    removeIncome();
    window.alert('Income deleted successfully.');
    return;
  }

  Alert.alert(
    'Delete income?',
    `Remove ${formatINR(income.amount)} from income history?`,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: removeIncome,
      },
    ],
  );
};


  const saveBudget = () => {
    const amount = Number(budgetInput);
    if (!Number.isFinite(amount) || amount <= 0) {
      Alert.alert('Valid budget required', 'Enter a monthly budget greater than zero.');
      return;
    }
    setMonthlyBudget(amount);
    setBudgetModalVisible(false);
    Alert.alert('Budget updated', `Your monthly budget is now ${formatINR(amount)}.`);
  };

  const openCategoryBudgetEditor = () => {
    const categories = Array.from(new Set([...EXPENSE_CATEGORIES, ...expenses.map(item => item.category).filter(Boolean), ...Object.keys(categoryBudgets)]));
    const draft: Record<string, string> = {};
    categories.forEach(category => {
      draft[category] = categoryBudgets[category] ? String(categoryBudgets[category]) : '';
    });
    setCategoryBudgetDraft(draft);
    setFinanceModalVisible(false);
    setCategoryBudgetModalVisible(true);
  };

  const saveCategoryBudgets = () => {
    const updated: Record<string, number> = {};
    for (const [category, rawValue] of Object.entries(categoryBudgetDraft) as [string, string][]) {
      const value = rawValue.trim() === '' ? 0 : Number(rawValue);
      if (!Number.isFinite(value) || value < 0) {
        Alert.alert('Invalid amount', `Enter a valid budget for ${category}, or leave it blank.`);
        return;
      }
      if (value > 0) updated[category] = value;
    }
    setCategoryBudgets(updated);
    setCategoryBudgetModalVisible(false);
    Alert.alert('Category budgets saved', 'Your category-wise monthly budgets have been updated.');
  };

  const addReminderRecord = async (reminder: ReminderItem): Promise<boolean> => {
    // Persist the reminder first. Browser notification permission/scheduling must
    // never prevent a reminder from appearing in LifeNest.
    const savedReminder: ReminderItem = { ...reminder };
    const nextReminders = [
      savedReminder,
      ...reminders.filter(item => item.id !== savedReminder.id),
    ];

    setReminders(nextReminders);
    if (userStorageKeys?.reminders) {
      try {
        await AsyncStorage.setItem(userStorageKeys.reminders, JSON.stringify(nextReminders));
      } catch (error) {
        console.error('REMINDER LOCAL SAVE ERROR:', error);
      }
    }
    syncFinanceSave('reminders', savedReminder);

    // On web, ask permission only from the explicit Enable Notifications action.
    // This avoids calling Notification.requestPermission() after asynchronous
    // storage work, when the browser may reject the permission prompt.
    let notificationId: string | null = null;
    let notificationIds: string[] = [];
    try {
      if (Platform.OS === 'web') {
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          if (savedReminder.repeatEvery && savedReminder.repeatUnit) {
            notificationIds = await scheduleRecurringReminderNotifications(savedReminder, 12, false);
          } else {
            notificationId = await scheduleReminderNotification(savedReminder, false);
          }
        }
      } else if (savedReminder.repeatEvery && savedReminder.repeatUnit) {
        notificationIds = await scheduleRecurringReminderNotifications(savedReminder, 12);
      } else {
        notificationId = await scheduleReminderNotification(savedReminder);
      }
    } catch (error) {
      console.error('REMINDER NOTIFICATION SCHEDULE ERROR:', error);
    }

    if (notificationId || notificationIds.length) {
      const reminderWithNotificationIds: ReminderItem = {
        ...savedReminder,
        ...(notificationId ? { notificationId } : {}),
        ...(notificationIds.length ? { notificationIds } : {}),
      };
      setReminders(previous => previous.map(item =>
        item.id === savedReminder.id ? reminderWithNotificationIds : item
      ));
      if (userStorageKeys?.reminders) {
        try {
          const latest = nextReminders.map(item =>
            item.id === savedReminder.id ? reminderWithNotificationIds : item
          );
          await AsyncStorage.setItem(userStorageKeys.reminders, JSON.stringify(latest));
        } catch (error) {
          console.error('REMINDER NOTIFICATION-ID SAVE ERROR:', error);
        }
      }
      syncFinanceSave('reminders', reminderWithNotificationIds);
    }

    return Boolean(notificationId || notificationIds.length);
  };

  const openEditBill = (bill: BillItem) => {
    if (bill.status === 'paid') {
      Alert.alert('Paid bill', 'Paid bills cannot be edited.');
      return;
    }
    setEditingBillId(bill.id);
    setBillTitle(bill.title);
    setBillProvider(bill.provider || '');
    setBillAmount(String(bill.amount));
    setBillDueDate(bill.dueDate || '');
    setBillNotes(bill.notes || '');
    if (!bill.repeatEvery || !bill.repeatUnit) setBillRepeatPreset('once');
    else if (bill.repeatUnit === 'month' && bill.repeatEvery === 1) setBillRepeatPreset('monthly');
    else if (bill.repeatUnit === 'month' && bill.repeatEvery === 3) setBillRepeatPreset('quarterly');
    else if (bill.repeatUnit === 'month' && bill.repeatEvery === 6) setBillRepeatPreset('halfYearly');
    else if (bill.repeatUnit === 'month' && bill.repeatEvery === 12) setBillRepeatPreset('yearly');
    else { setBillRepeatPreset('custom'); setBillCustomRepeatEvery(String(bill.repeatEvery)); setBillCustomRepeatUnit(bill.repeatUnit); }
    setBillModalVisible(true);
  };

  const resetBillForm = () => {
    setEditingBillId(null);
    setBillTitle(''); setBillProvider(''); setBillAmount(''); setBillDueDate(''); setBillNotes('');
    setBillRepeatPreset('once'); setBillCustomRepeatEvery('3'); setBillCustomRepeatUnit('month');
  };

  const saveBill = async () => {
    const amount = Number(billAmount);
    const dueDate = billDueDate.trim() ? normalizeDateInput(billDueDate) : null;
    if (!billTitle.trim()) {
      Alert.alert('Bill name required', 'Enter a name for this bill.');
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      Alert.alert('Valid amount required', 'Enter a bill amount greater than zero.');
      return;
    }
    if (billDueDate.trim() && !dueDate) {
      Alert.alert('Invalid due date', 'Use YYYY-MM-DD or DD/MM/YYYY.');
      return;
    }
    let repeatEvery: number | undefined;
    let repeatUnit: RepeatUnit | undefined;
    if (billRepeatPreset === 'monthly') { repeatEvery = 1; repeatUnit = 'month'; }
    if (billRepeatPreset === 'quarterly') { repeatEvery = 3; repeatUnit = 'month'; }
    if (billRepeatPreset === 'halfYearly') { repeatEvery = 6; repeatUnit = 'month'; }
    if (billRepeatPreset === 'yearly') { repeatEvery = 12; repeatUnit = 'month'; }
    if (billRepeatPreset === 'custom') {
      const customValue = Number(billCustomRepeatEvery);
      if (!Number.isInteger(customValue) || customValue < 1 || customValue > 365) {
        Alert.alert('Invalid repeat interval', 'Enter a whole number from 1 to 365.');
        return;
      }
      repeatEvery = customValue;
      repeatUnit = billCustomRepeatUnit;
    }
    if (repeatEvery && !dueDate) {
      Alert.alert('Due date required', 'Add a due date before setting a recurring bill.');
      return;
    }

    if (editingBillId) {
      const existingBill = bills.find(item => item.id === editingBillId);
      if (!existingBill || existingBill.status === 'paid') {
        Alert.alert('Unable to edit bill', 'This bill could not be found or has already been paid.');
        return;
      }
      const updatedBill: BillItem = {
        ...existingBill, title: billTitle.trim(), provider: billProvider.trim(),
        amount, dueDate, notes: billNotes.trim(),
        repeatEvery, repeatUnit,
      };
      setBills(previous => previous.map(item => item.id === editingBillId ? updatedBill : item));
      syncFinanceSave('bills', updatedBill);

      const linkedReminder = reminders.find(item => item.linkedBillId === editingBillId);
      if (linkedReminder) {
        await cancelReminderNotification(linkedReminder);
        setReminders(previous => previous.filter(item => item.id !== linkedReminder.id));
        syncFinanceDelete('reminders', linkedReminder.id);
      }
      if (dueDate) {
        const reminder: ReminderItem = {
          id: linkedReminder?.id || `reminder-${Date.now()}-bill`,
          title: `Pay ${updatedBill.provider || updatedBill.title}`,
          dueDate, dueTime: linkedReminder?.dueTime || '09:00',
          notes: `Payment due for ${updatedBill.title}.`, completed: false,
          type: 'bill', linkedBillId: editingBillId,
          createdAt: linkedReminder?.createdAt || new Date().toISOString(),
        };
        await addReminderRecord(reminder);
      }
      setBillModalVisible(false);
      resetBillForm();
      Alert.alert('Bill updated', 'Your bill details have been updated. Its linked reminder has also been refreshed.');
      return;
    }

    const billId = `bill-${Date.now()}`;
    const bill: BillItem = {
      id: billId, title: billTitle.trim(), provider: billProvider.trim(),
      amount, currency: 'INR', dueDate, notes: billNotes.trim(),
      status: 'pending', ...(repeatEvery && repeatUnit ? { repeatEvery, repeatUnit } : {}),
      createdAt: new Date().toISOString(),
    };
    setBills(previous => [bill, ...previous]);
    syncFinanceSave('bills', bill);
    if (dueDate) {
      const reminder: ReminderItem = {
        id: `reminder-${Date.now()}-bill`,
        title: `Pay ${bill.provider || bill.title}`, dueDate, dueTime: '09:00',
        notes: `Payment due for ${bill.title}.`, completed: false,
        type: 'bill', linkedBillId: billId,
        createdAt: new Date().toISOString(),
      };
      await addReminderRecord(reminder);
    }
    setBillModalVisible(false);
    resetBillForm();
    const repeatLabel = repeatEvery && repeatUnit ? ` It will repeat every ${repeatEvery} ${repeatUnit}${repeatEvery === 1 ? '' : 's'} after you mark each bill as paid.` : '';
    Alert.alert('Bill saved', dueDate
      ? `Bill added to your pending list. A reminder is set for 9:00 AM; allow notifications to receive an alert.${repeatLabel}`
      : 'Bill added to your pending list.');
  };

  
  const markBillPaid = async (bill: BillItem) => {
    if (bill.status === 'paid') return;

    const confirmed = await confirmLocalAction(
      'Mark bill as paid?',
      `${bill.title} · ${formatINR(bill.amount)}\nThis will also add the payment to your expense history.`
    );

    if (!confirmed) return;

    const existingExpense = expenses.find(item => item.sourceBillId === bill.id);
    const expenseId = existingExpense?.id || `expense-bill-${bill.id}`;

    if (!existingExpense) {
      const expense: ExpenseItem = {
        id: expenseId,
        amount: bill.amount,
        category: 'Bills',
        description: bill.provider ? `${bill.title} · ${bill.provider}` : bill.title,
        date: getLocalDateString(),
        sourceBillId: bill.id,
        ...(bill.documentId ? { sourceDocumentId: bill.documentId } : {}),
        createdAt: new Date().toISOString(),
      };

      setExpenses(previous => [expense, ...previous]);
      syncFinanceSave('expenses', expense);
    }

    const paidBill: BillItem = { ...bill, status: 'paid', expenseId };

    setBills(previous => previous.map(item =>
      item.id === bill.id ? paidBill : item
    ));
    syncFinanceSave('bills', paidBill);

    reminders.filter(item => item.linkedBillId === bill.id).forEach(item => {
      void cancelReminderNotification(item);
    });

    reminders.filter(item => item.linkedBillId === bill.id).forEach(item => {
      syncFinanceSave('reminders', {
        ...item,
        completed: true,
        notificationId: undefined,
        notificationIds: undefined,
      });
    });

    setReminders(previous => previous.map(item =>
      item.linkedBillId === bill.id
        ? { ...item, completed: true, notificationId: undefined, notificationIds: undefined }
        : item
    ));

    let nextBillCreated = false;

    if (bill.repeatEvery && bill.repeatUnit && bill.dueDate) {
      const nextDueDate = getNextBillDueDate(bill.dueDate, bill.repeatEvery, bill.repeatUnit);
      const nextBillId = `${bill.id}-next-${nextDueDate}`;
      const alreadyCreated = bills.some(item => item.id === nextBillId);

      if (!alreadyCreated) {
        const nextBill: BillItem = {
          ...bill,
          id: nextBillId,
          dueDate: nextDueDate,
          status: 'pending',
          expenseId: undefined,
          createdAt: new Date().toISOString(),
        };

        setBills(previous => previous.some(item => item.id === nextBillId)
          ? previous
          : [nextBill, ...previous]
        );
        syncFinanceSave('bills', nextBill);

        const nextReminder: ReminderItem = {
          id: `reminder-${nextBillId}`,
          title: `Pay ${bill.provider || bill.title}`,
          dueDate: nextDueDate,
          dueTime: '09:00',
          notes: `Payment due for ${bill.title}.`,
          completed: false,
          type: 'bill',
          linkedBillId: nextBillId,
          createdAt: new Date().toISOString(),
        };

        await addReminderRecord(nextReminder);
        nextBillCreated = true;
      }
    }

    const successMessage = nextBillCreated
      ? 'The bill is marked as paid and counted in expenses. Your next recurring bill has been created.'
      : 'The bill is marked as paid and counted in this month’s expenses.';

    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.alert(successMessage);
    } else {
      Alert.alert('Payment recorded', successMessage);
    }
  };

  const deleteBill = async (bill: BillItem) => {
    const confirmed = await confirmLocalAction(
      'Delete bill?',
      `Remove "${bill.title}" from your bill tracker?`
    );

    if (!confirmed) return;

    setBills(previous => previous.filter(item => item.id !== bill.id));
    syncFinanceDelete('bills', bill.id);

    reminders.filter(item => item.linkedBillId === bill.id).forEach(item => {
      void cancelReminderNotification(item);
      syncFinanceDelete('reminders', item.id);
    });

    setReminders(previous => previous.filter(item => item.linkedBillId !== bill.id));
  };

  const saveReminder = async () => {
    if (isSavingReminder) return;
    const normalizedDate = normalizeDateInput(reminderDate);
    if (!reminderTitle.trim()) {
      showReminderFeedback('Reminder title required', 'Enter what you want to be reminded about.');
      return;
    }
    if (!normalizedDate) {
      showReminderFeedback('Valid date required', 'Use YYYY-MM-DD or DD/MM/YYYY.');
      return;
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(reminderTime)) {
      showReminderFeedback('Valid time required', 'Enter the time in HH:MM format, for example 09:30 or 18:45.');
      return;
    }
    const reminderDateTime = combineReminderDateTime(normalizedDate, reminderTime);
    if (reminderDateTime.getTime() <= Date.now()) {
      showReminderFeedback('Choose a future time', 'Please select a date and time that is later than now.');
      return;
    }

    setIsSavingReminder(true);
    try {
      const reminder: ReminderItem = {
        id: `reminder-${Date.now()}`, title: reminderTitle.trim(),
        dueDate: normalizedDate, dueTime: reminderTime, notes: reminderNotes.trim(),
        completed: false, type: 'custom', createdAt: new Date().toISOString(),
      };
      const notificationScheduled = await addReminderRecord(reminder);
      closeReminderModal();
      setReminderTitle('');
      setReminderDate(getLocalDateString());
      setReminderTime('09:00');
      setReminderNotes('');
      showReminderFeedback(
        notificationScheduled ? 'Reminder saved' : 'Reminder saved in LifeNest',
        notificationScheduled
          ? `You will be notified on ${formatDateLabel(normalizedDate)} at ${formatTimeLabel(reminderTime)}.`
          : Platform.OS === 'web'
            ? 'Your reminder has been saved in LifeNest. Allow browser notifications for this website. Browser alerts are best-effort while LifeNest is open; they are not guaranteed after the tab or browser is closed.'
            : 'The reminder has been saved in LifeNest, but notifications are not enabled. Allow LifeNest notifications in your device settings to receive alerts.'
      );
    } catch (error) {
      console.error('SAVE REMINDER ERROR:', error);
      showReminderFeedback('Could not save reminder', 'Please try again. If the problem continues, check your internet connection and sign in again.');
    } finally {
      setIsSavingReminder(false);
    }
  };

  const toggleReminder = async (reminder: ReminderItem) => {
    if (!reminder.completed) {
      await cancelReminderNotification(reminder);
      if (reminder.repeatEvery && reminder.repeatUnit) {
        // Completing a recurring bill marks this occurrence as handled and advances the next due date.
        const nextOccurrence = getNextRecurringOccurrence(reminder);
        if (!nextOccurrence) return;
        const advanced: ReminderItem = {
          ...reminder, dueDate: nextOccurrence.date, repeatOccurrence: nextOccurrence.occurrence,
          completed: false, notificationId: undefined, notificationIds: undefined,
        };
        let notificationIds: string[] = [];
        try { notificationIds = await scheduleRecurringReminderNotifications(advanced, 12); }
        catch (error) { console.log('RECURRING REMINDER RESCHEDULE ERROR:', error); }
        const updatedReminder = { ...advanced, ...(notificationIds.length ? { notificationIds } : {}) };
        setReminders(previous => previous.map(item => item.id === reminder.id
          ? updatedReminder : item));
        syncFinanceSave('reminders', updatedReminder);
        return;
      }
      const completedReminder = { ...reminder, completed: true, notificationId: undefined, notificationIds: undefined };
      setReminders(previous => previous.map(item =>
        item.id === reminder.id ? completedReminder : item
      ));
      syncFinanceSave('reminders', completedReminder);
      return;
    }
    const reopened = { ...reminder, completed: false, notificationId: undefined, notificationIds: undefined };
    let notificationId: string | null = null;
    let notificationIds: string[] = [];
    try {
      if (reopened.repeatEvery && reopened.repeatUnit) notificationIds = await scheduleRecurringReminderNotifications(reopened, 12);
      else notificationId = await scheduleReminderNotification(reopened);
    } catch (error) { console.log('REMINDER RESCHEDULE ERROR:', error); }
    const reopenedReminder = {
      ...reopened,
      ...(notificationId ? { notificationId } : {}),
      ...(notificationIds.length ? { notificationIds } : {}),
    };
    setReminders(previous => previous.map(item => item.id === reminder.id
      ? reopenedReminder : item));
    syncFinanceSave('reminders', reopenedReminder);
  };

 
const deleteReminder = async (reminder: ReminderItem) => {
  const removeReminder = async () => {
    await cancelReminderNotification(reminder);

    setReminders(previous =>
      previous.filter(item => item.id !== reminder.id),
    );

    syncFinanceDelete('reminders', reminder.id);
  };

  if (Platform.OS === 'web') {
    const confirmed = window.confirm(
      `Remove "${reminder.title}"?`
    );

    if (!confirmed) return;

    try {
      await removeReminder();
      window.alert('Reminder deleted successfully.');
    } catch (error) {
      console.error('REMINDER DELETE ERROR:', error);
      window.alert('Could not delete the reminder. Please try again.');
    }

    return;
  }

  Alert.alert(
    'Delete reminder?',
    `Remove "${reminder.title}"?`,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await removeReminder();
          } catch (error) {
            console.error('REMINDER DELETE ERROR:', error);
            Alert.alert('Error', 'Could not delete the reminder.');
          }
        },
      },
    ],
  );
};


  const openBillReminderSetup = (document: DocumentItem) => {
    const extractedDueDate = document.aiAnalysis?.dueDate
      ? normalizeDateInput(document.aiAnalysis.dueDate)
      : null;
    setPendingBillDocument(document);
    setBillReminderAmount(
      document.aiAnalysis?.amount !== null && document.aiAnalysis?.amount !== undefined
        ? String(document.aiAnalysis.amount)
        : ''
    );
    setBillReminderDueDate(extractedDueDate || getLocalDateString());
    setBillReminderTime('09:00');
    setShowBillReminderDatePicker(false);
    setShowBillReminderTimePicker(false);
    setBillRepeatPreset('once');
    setBillCustomRepeatEvery('3');
    setBillCustomRepeatUnit('month');
    setBillReminderModalVisible(true);
  };

  const saveScannedBillWithReminder = async () => {
    if (isSavingBillReminder || !pendingBillDocument) return;

    const normalizedDueDate = normalizeDateInput(billReminderDueDate);
    const parsedAmount = Number(String(billReminderAmount).replace(/[,₹\\s]/g, ''));
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      showReminderFeedback('Valid bill amount required', 'Enter the bill amount before tracking this bill.');
      return;
    }
    if (!normalizedDueDate) {
      showReminderFeedback('Valid due date required', 'Choose the bill due date before saving the reminder.');
      return;
    }
    const timeValue = String(billReminderTime ?? '').trim();

const timeMatch = timeValue.match(
  /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/
);

if (!timeMatch) {
  showReminderFeedback(
    'Valid reminder time required',
    'Please select a valid reminder time.'
  );
  return;
}

const normalizedReminderTime =
  `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}`;

    let repeatEvery: number | undefined;
    let repeatUnit: RepeatUnit | undefined;
    if (billRepeatPreset === 'monthly') { repeatEvery = 1; repeatUnit = 'month'; }
    if (billRepeatPreset === 'quarterly') { repeatEvery = 3; repeatUnit = 'month'; }
    if (billRepeatPreset === 'halfYearly') { repeatEvery = 6; repeatUnit = 'month'; }
    if (billRepeatPreset === 'yearly') { repeatEvery = 12; repeatUnit = 'month'; }
    if (billRepeatPreset === 'custom') {
      const customValue = Number(billCustomRepeatEvery);
      if (!Number.isInteger(customValue) || customValue < 1 || customValue > 365) {
        showReminderFeedback('Invalid repeat interval', 'Enter a whole number from 1 to 365.');
        return;
      }
      repeatEvery = customValue;
      repeatUnit = billCustomRepeatUnit;
    }

    setIsSavingBillReminder(true);
    try {
      const saved = await addBillFromDocument(
        pendingBillDocument,
        normalizedDueDate,
        parsedAmount,
       normalizedReminderTime,
        repeatEvery,
        repeatUnit,
      );
      if (!saved) return;

      setBillReminderModalVisible(false);
      setShowBillReminderDatePicker(false);
      setShowBillReminderTimePicker(false);
      setPendingBillDocument(null);
    } catch (error) {
      console.error('TRACK BILL SAVE ERROR:', error);
      showReminderFeedback(
        'Could not track this bill',
        error instanceof Error ? error.message : 'An unexpected error occurred. Your bill may not have been saved; please try again.',
      );
    } finally {
      setIsSavingBillReminder(false);
    }
  };

  const addBillFromDocument = async (
    document: DocumentItem,
    dueDateValue: string,
    amountValue: number,
    reminderTimeValue = '09:00',
    repeatEvery?: number,
    repeatUnit?: RepeatUnit,
  ): Promise<boolean> => {
    const analysis = document.aiAnalysis;
    if (!analysis) {
      showReminderFeedback('Bill details unavailable', 'Please review the scanned document details and try again.');
      return false;
    }
    if (!Number.isFinite(amountValue) || amountValue <= 0) {
      showReminderFeedback('Valid bill amount required', 'Enter an amount greater than zero.');
      return false;
    }
    // If a previous attempt saved the bill but failed before saving its
    // reminder, allow this action to repair/update the existing linked records.
    const existingBillForDocument = bills.find(item => item.documentId === document.id);
    const billId = existingBillForDocument?.id || `bill-document-${document.id}`;
    const dueDate = normalizeDateInput(dueDateValue);
    if (!dueDate) {
      showReminderFeedback('Valid due date required', 'Choose a valid bill due date.');
      return false;
    }

    const bill: BillItem = {
      id: billId,
      title: document.title,
      provider: analysis.provider || '',
      amount: amountValue,
      currency: analysis.currency || 'INR',
      dueDate,
      notes: analysis.invoiceNumber ? `Invoice: ${analysis.invoiceNumber}` : '',
      status: 'pending',
      documentId: document.id,
      ...(repeatEvery && repeatUnit ? { repeatEvery, repeatUnit } : {}),
      createdAt: existingBillForDocument?.createdAt || new Date().toISOString(),
    };

    const nextBills = [
      bill,
      ...bills.filter(item => item.id !== bill.id && item.documentId !== document.id),
    ];
    setBills(nextBills);
    if (userStorageKeys?.bills) {
      try {
        await AsyncStorage.setItem(userStorageKeys.bills, JSON.stringify(nextBills));
      } catch (error) {
        console.error('BILL LOCAL SAVE ERROR:', error);
      }
    }
    syncFinanceSave('bills', bill);

    const reminder: ReminderItem = {
      id: `reminder-document-${document.id}`,
      title: `Pay ${analysis.provider || document.title}`,
      dueDate,
      dueTime: reminderTimeValue,
      notes: `Payment due for the document "${document.title}".`,
      completed: false,
      type: 'bill',
      linkedBillId: billId,
      ...(repeatEvery && repeatUnit
        ? { repeatEvery, repeatUnit, repeatAnchorDate: dueDate, repeatOccurrence: 0 }
        : {}),
      sourceDocumentId: document.id,
      createdAt: new Date().toISOString(),
    };

    // Reminder persistence is independent of notification permission.
    const notificationScheduled = await addReminderRecord(reminder);
    const repeatDescription = !repeatEvery || !repeatUnit
      ? 'one-time'
      : `every ${repeatEvery} ${repeatUnit}${repeatEvery === 1 ? '' : 's'}`;

    const reminderTimeHasPassed =
      combineReminderDateTime(dueDate, reminderTimeValue).getTime() <= Date.now();
    const oneTimeReminderAlreadyDue =
      (!repeatEvery || !repeatUnit) && reminderTimeHasPassed;

    showReminderFeedback(
      'Bill tracked successfully',
      `The bill is now in Pending Bills and its reminder is in Upcoming Reminders. ` +
      `Reminder: ${formatDateLabel(dueDate)} at ${formatTimeLabel(reminderTimeValue)} (${repeatDescription}). ` +
      (Platform.OS === 'web'
        ? (notificationScheduled
          ? 'A browser alert is scheduled while LifeNest remains open. Closed-browser delivery requires cloud push notifications.'
          : oneTimeReminderAlreadyDue
            ? 'The selected reminder time has already passed, so no browser alert was scheduled. The reminder is still saved; edit it and choose a future time to receive an alert.'
            : 'The reminder is saved. Use the Enable notifications button beside Upcoming reminders to allow browser alerts while LifeNest is open. Closed-browser delivery requires cloud push notifications.')
        : 'The reminder is saved. Check LifeNest notification permission in your device settings.')
    );
    return true;
  };
  const addExpiryReminderFromDocument = async (document: DocumentItem) => {
    const analysis = document.aiAnalysis;
    const dueDate = analysis?.expiryDate ? normalizeDateInput(analysis.expiryDate) : null;
    if (!dueDate || reminders.some(item => item.sourceDocumentId === document.id && item.type === 'expiry')) return;
    const reminder: ReminderItem = {
      id: `reminder-expiry-${document.id}`,
      title: `Renew / check ${document.title}`,
      dueDate,
      dueTime: '09:00',
      notes: analysis?.provider ? `Provider: ${analysis.provider}` : 'Expiry date extracted from this document.',
      completed: false,
      type: 'expiry',
      sourceDocumentId: document.id,
      createdAt: new Date().toISOString(),
    };
    const notificationScheduled = await addReminderRecord(reminder);
    Alert.alert('Expiry reminder created', notificationScheduled
      ? `LifeNest will notify you on ${formatDateLabel(dueDate)} at 9:00 AM.`
      : Platform.OS === 'web'
        ? `LifeNest saved the reminder for ${formatDateLabel(dueDate)}. Allow browser notifications; browser alerts are best-effort while LifeNest is open.`
        : `LifeNest saved the reminder for ${formatDateLabel(dueDate)}, but phone notifications are not enabled.`);
  };


  const addExpenseFromDocument = (document: DocumentItem) => {
    const analysis = document.aiAnalysis;
    if (!analysis || !Number.isFinite(Number(analysis.amount)) || Number(analysis.amount) <= 0) return;
    if (expenses.some(item => item.sourceDocumentId === document.id)) return;
    const expense: ExpenseItem = {
      id: `expense-document-${document.id}`,
      amount: Number(analysis.amount),
      category: 'Other',
      description: analysis.provider ? `${document.title} · ${analysis.provider}` : document.title,
      date: (analysis.billDate && normalizeDateInput(analysis.billDate)) || getLocalDateString(),
      sourceDocumentId: document.id,
      createdAt: new Date().toISOString(),
    };
    setExpenses(previous => [expense, ...previous]);
    syncFinanceSave('expenses', expense);
    Alert.alert('Expense recorded', `${formatINR(expense.amount)} was added under Other. You can edit its category in Finance overview.`);
  };


  const currentCategoryForFinalSelection = getCategoryByName(finalCategoryName);
  const finalSubcategoryOptions = currentCategoryForFinalSelection?.subcategories ?? [];

  const currentMonthKey = getLocalDateString().slice(0, 7);
  const monthlyExpenses = expenses.filter(item => isSameMonth(item.date, currentMonthKey));
  const monthlyIncomes = incomes.filter(item => isSameMonth(item.date, currentMonthKey));
  const monthlyExpenseTotal = monthlyExpenses.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const monthlyIncomeTotal = monthlyIncomes.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const monthlySavings = monthlyIncomeTotal - monthlyExpenseTotal;
  const budgetRemaining = monthlyBudget - monthlyExpenseTotal;
  const budgetProgress = monthlyBudget > 0 ? Math.min(100, Math.max(0, monthlyExpenseTotal / monthlyBudget * 100)) : 0;
  const pendingBills = bills.filter(item => String(item.status || 'pending').trim().toLowerCase() !== 'paid');
  const upcomingBills = [...pendingBills]
    .sort((a, b) => {
      if (!a.dueDate && !b.dueDate) return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return a.dueDate.localeCompare(b.dueDate);
    })
    .slice(0, 3);
  const overdueBills = pendingBills.filter(item => getBillOverdueDays(item.dueDate) > 0);
  const nonOverduePendingBills = pendingBills.filter(item => getBillOverdueDays(item.dueDate) === 0);
  const overdueBillTotal = overdueBills.reduce((sum, bill) => sum + Number(bill.amount || 0), 0);
  const openReminders = reminders.filter(item => item.completed !== true).sort((a, b) => combineReminderDateTime(a.dueDate, a.dueTime || '09:00').getTime() - combineReminderDateTime(b.dueDate, b.dueTime || '09:00').getTime());
  const upcomingReminders = openReminders;
  const allExpenseCategories = Array.from(new Set([
    ...EXPENSE_CATEGORIES,
    ...expenses.map(item => item.category).filter(Boolean),
    ...Object.keys(categoryBudgets),
  ]));
  const categorySpending = allExpenseCategories.map(category => ({
    category,
    amount: monthlyExpenses.filter(item => item.category === category)
      .reduce((sum, item) => sum + Number(item.amount || 0), 0),
    budget: categoryBudgets[category] || 0,
  })).filter(item => item.amount > 0 || item.budget > 0)
    .sort((a, b) => b.amount - a.amount);
  const dashboardCategoryBudgets = categorySpending
    .filter(item => item.budget > 0)
    .sort((a, b) => (b.amount / b.budget) - (a.amount / a.budget))
    .slice(0, 3);

  // Month-specific report data is calculated from the existing saved income and expense records.
  const reportExpenses = expenses.filter(item => isSameMonth(item.date, reportMonthKey));
  const reportIncomes = incomes.filter(item => isSameMonth(item.date, reportMonthKey));
  const reportExpenseTotal = reportExpenses.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const reportIncomeTotal = reportIncomes.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const reportNetSavings = reportIncomeTotal - reportExpenseTotal;
  const reportCategoryTotals = Array.from(new Set(reportExpenses.map(item => item.category).filter(Boolean)))
    .map(category => ({
      category,
      amount: reportExpenses.filter(item => item.category === category)
        .reduce((sum, item) => sum + Number(item.amount || 0), 0),
    }))
    .sort((a, b) => b.amount - a.amount);
  const reportMonthDate = new Date(Number(reportMonthKey.slice(0, 4)), Number(reportMonthKey.slice(5, 7)) - 1, 1);
  const reportMonthLabel = reportMonthDate.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  const reportTrend = Array.from({ length: 6 }, (_, index) => {
    const monthDate = new Date(reportMonthDate.getFullYear(), reportMonthDate.getMonth() - (5 - index), 1);
    const key = `${monthDate.getFullYear()}-${String(monthDate.getMonth() + 1).padStart(2, '0')}`;
    const total = expenses.filter(item => isSameMonth(item.date, key))
      .reduce((sum, item) => sum + Number(item.amount || 0), 0);
    return { key, label: monthDate.toLocaleDateString('en-IN', { month: 'short' }), total };
  });
  const reportTrendMaximum = Math.max(1, ...reportTrend.map(item => item.total));
  const previousReportMonth = new Date(reportMonthDate.getFullYear(), reportMonthDate.getMonth() - 1, 1);
  const previousReportMonthKey = `${previousReportMonth.getFullYear()}-${String(previousReportMonth.getMonth() + 1).padStart(2, '0')}`;
  const previousReportExpenseTotal = expenses
    .filter(item => isSameMonth(item.date, previousReportMonthKey))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const reportExpenseChange = reportExpenseTotal - previousReportExpenseTotal;
  const selectedCategoryItem = categoryTree.find(item => item.name === selectedCategory);

  const renderDocumentCard = (doc: DocumentItem) => (
    <View key={doc.id} style={styles.documentCard}>
      <TouchableOpacity style={styles.documentOpen} onPress={() => openDocument(doc)}>
        <View style={styles.fileIcon}>
          <Ionicons name="document-text-outline" size={24} color="#7054E8" />
        </View>
        <View style={styles.documentInfo}>
          <Text style={styles.documentTitle} numberOfLines={1}>{doc.title}</Text>
          <Text style={styles.documentDetail}>
            {doc.subcategory
              ? `${doc.category} • ${doc.subcategory} • ${doc.detail}`
              : doc.category
                ? `${doc.category} • ${doc.detail}`
                : doc.detail}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={19} color="#A29DB4" />
      </TouchableOpacity>
      <TouchableOpacity style={styles.deleteButton} onPress={() => deleteDocument(doc)}>
        <Ionicons name="trash-outline" size={20} color="#D65B83" />
      </TouchableOpacity>
    </View>
  );

  const renderCategoryCard = (category: CategoryItem) => (
    <View key={category.id} style={styles.categoryCardContainer}>
      <TouchableOpacity
        style={[styles.categoryCard, { width: '100%' }]}
        activeOpacity={0.8}
        onPress={() => {
          setSearch('');
          setSelectedCategory(category.name);
          setSelectedSubcategory(null);
        }}
      >
        <View style={[styles.categoryIcon, { backgroundColor: category.background }]}>
          <Ionicons name={category.icon as any} size={24} color={category.color} />
        </View>
        <Text style={styles.categoryName} numberOfLines={1}>{category.name}</Text>
        <Text style={styles.categoryCount}>
          {getCategoryCount(category.name)} document{getCategoryCount(category.name) === 1 ? '' : 's'}
        </Text>
        <View style={styles.categoryArrow}>
          <Ionicons name="arrow-forward" size={15} color="#7054E8" />
        </View>
      </TouchableOpacity>
      {category.isCustom && (
        <TouchableOpacity style={styles.categoryDeleteButton} onPress={() => void deleteCustomCategory(category)} accessibilityLabel={`Delete ${category.name} category`}>
          <Ionicons name="trash-outline" size={16} color="#D65B83" />
        </TouchableOpacity>
      )}
    </View>
  );

  const renderSubcategoryCard = (category: CategoryItem, subcategory: SubcategoryItem) => (
    <View key={subcategory.id} style={styles.categoryCardContainer}>
      <TouchableOpacity
        style={[styles.categoryCard, { width: '100%' }]}
        activeOpacity={0.8}
        onPress={() => {
          setSearch('');
          setSelectedSubcategory(subcategory.name);
        }}
      >
        <View style={[styles.categoryIcon, { backgroundColor: category.background }]}>
          <Ionicons name="folder-outline" size={24} color={category.color} />
        </View>
        <Text style={styles.categoryName} numberOfLines={2}>{subcategory.name}</Text>
        <Text style={styles.categoryCount}>
          {getSubcategoryCount(category.name, subcategory.name)} document(s)
        </Text>
        <View style={styles.categoryArrow}>
          <Ionicons name="arrow-forward" size={15} color="#7054E8" />
        </View>
      </TouchableOpacity>
      {subcategory.isCustom && (
        <TouchableOpacity style={styles.categoryDeleteButton} onPress={() => void deleteCustomSubcategory(category, subcategory)} accessibilityLabel={`Delete ${subcategory.name} subcategory`}>
          <Ionicons name="trash-outline" size={16} color="#D65B83" />
        </TouchableOpacity>
      )}
    </View>
  );

  const directCategoryDocuments = selectedCategory
    ? filteredDocuments.filter(doc => !doc.subcategory)
    : [];

  const visibleCategoryDocuments = selectedSubcategory
    ? filteredDocuments.filter(doc => doc.subcategory?.toLowerCase() === selectedSubcategory.toLowerCase())
    : directCategoryDocuments;

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" />
      <Modal visible={Boolean(savedBillDocumentPrompt)} transparent animationType="fade" onRequestClose={() => setSavedBillDocumentPrompt(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.nameModalIcon}><Ionicons name="checkmark-circle-outline" size={28} color="#239D83" /></View>
            <Text style={styles.modalTitle}>Bill document saved</Text>
            <Text style={styles.modalSubtitle}>Your document is saved. Would you also like to add it to Pending Bills and set a payment reminder?</Text>
            <TouchableOpacity
              style={styles.continueButton}
              onPress={() => {
                const documentToTrack = savedBillDocumentPrompt;
                setSavedBillDocumentPrompt(null);
                if (documentToTrack) openBillReminderSetup(documentToTrack);
              }}
            >
              <Text style={styles.continueButtonText}>Track this bill</Text>
              <Ionicons name="arrow-forward" size={18} color="#FFFFFF" />
            </TouchableOpacity>
            <TouchableOpacity style={styles.modalCancel} onPress={() => setSavedBillDocumentPrompt(null)}>
              <Text style={styles.modalCancelText}>Not now</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
      <ScrollView showsVerticalScrollIndicator={false}>
        {/* Purple Dashboard Header */}
        <View style={styles.topSection}>
          <View style={styles.header}>
            <View>
              <Text style={styles.brand}>LifeNest</Text>
              <Text style={styles.greeting}>YOUR PERSONAL ORGANIZER</Text>
            </View>
           <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
             {Platform.OS === 'web' && !isPwaInstalled && (
               <TouchableOpacity
                 onPress={() => void installLifeNestPwa()}
                 style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(255,255,255,0.18)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)', borderRadius: 18, paddingHorizontal: 11, paddingVertical: 9 }}
                 accessibilityRole="button"
                 accessibilityLabel="Install LifeNest or add it to your home screen"
               >
                 <Ionicons name="download-outline" size={17} color="#FFFFFF" />
                 <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '700' }}>Install</Text>
               </TouchableOpacity>
             )}
             <TouchableOpacity style={styles.profileButton} onPress={handleLogout}>
               <Ionicons name="person-outline" size={23} color="#FFFFFF" />
             </TouchableOpacity>
           </View>
          </View>
          <Text style={styles.welcome}>Everything in its place.</Text>
          <Text style={styles.welcomeSub}>Your documents, bills and daily life — all organized.</Text>
          <View style={styles.heroCard}>
            <View style={styles.heroTop}>
              <View>
                <Text style={styles.heroLabel}>YOUR LIFE AT A GLANCE</Text>
                <Text style={styles.heroTitle}>Stay on top of it all.</Text>
              </View>
              <View style={styles.heroIcon}>
                <Ionicons name="sparkles" size={25} color="#FFFFFF" />
              </View>
            </View>
            <View style={styles.heroDivider} />
            <View style={styles.heroBottom}>
              <View>
                <Text style={styles.heroNumber}>{documents.length}</Text>
                <Text style={styles.heroCaption}>Documents saved</Text>
              </View>
              <TouchableOpacity style={styles.heroButton} onPress={addDocument}>
                <Text style={styles.heroButtonText}>+ Add new</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>

        <View style={styles.content}>
          {/* Search */}
          <View style={styles.searchBox}>
            <Ionicons name="search-outline" size={21} color="#77718F" />
            <TextInput
              placeholder="Search documents..."
              placeholderTextColor="#A29DB4"
              style={styles.searchInput}
              value={search}
              onChangeText={setSearch}
            />
            {search.length > 0 && (
              <TouchableOpacity onPress={() => setSearch('')}>
                <Ionicons name="close-circle" size={20} color="#77718F" />
              </TouchableOpacity>
            )}
          </View>

          {selectedCategory === null ? (
            <>
              <View style={styles.sectionHeader}>
                <Text style={styles.sectionTitle}>Your overview</Text>
                <Text style={styles.sectionSub}>A little snapshot of your life</Text>
              </View>
              <View style={styles.statsRow}>
                <View style={styles.statCard}>
                  <View style={[styles.statIcon, { backgroundColor: '#F0ECFF' }]}>
                    <Ionicons name="documents-outline" size={22} color="#7054E8" />
                  </View>
                  <Text style={styles.statNumber}>{documents.length}</Text>
                  <Text style={styles.statLabel}>Documents</Text>
                </View>
                <TouchableOpacity
                  activeOpacity={0.78}
                  style={styles.statCard}
                  onPress={() => setPendingBillsModalVisible(true)}
                >
                  <View style={[styles.statIcon, { backgroundColor: '#FFF3E5' }]}>
                    <Ionicons name="receipt-outline" size={22} color="#E89B42" />
                  </View>
                  <Text style={styles.statNumber}>{String(pendingBills.length).padStart(2, '0')}</Text>
                  <Text style={styles.statLabel}>Pending bills</Text>
                  <Text style={{ color: '#7054E8', fontSize: 10, marginTop: 3, fontWeight: '600' }}>View details</Text>
                </TouchableOpacity>
                <View style={styles.statCard}>
                  <View style={[styles.statIcon, { backgroundColor: '#E5F7F1' }]}>
                    <Ionicons name="wallet-outline" size={22} color="#239D83" />
                  </View>
                  <Text style={styles.statNumber}>{formatINR(monthlyExpenseTotal)}</Text>
                  <Text style={styles.statLabel}>Expenses</Text>
                </View>
              </View>

              <View style={styles.sectionHeader}>
                <Text style={styles.sectionTitle}>Money & reminders</Text>
                <Text style={styles.sectionSub}>Your monthly finances and upcoming tasks</Text>
              </View>
              <View style={styles.financePanel}>
                <View style={styles.financeTopRow}>
                  <View>
                    <Text style={styles.financeEyebrow}>SPENT THIS MONTH</Text>
                    <Text style={styles.financeMainAmount}>{formatINR(monthlyExpenseTotal)}</Text>
                  </View>
                  <TouchableOpacity style={styles.financeDetailsButton} onPress={() => setFinanceModalVisible(true)}>
                    <Text style={styles.financeDetailsButtonText}>Details</Text>
                    <Ionicons name="chevron-forward" size={14} color="#7054E8" />
                  </TouchableOpacity>
                </View>
                <View style={styles.budgetTrack}>
                  <View style={[styles.budgetFill, { width: `${budgetProgress}%`, backgroundColor: budgetProgress >= 100 ? '#D65B83' : '#7054E8' }]} />
                </View>
                <View style={styles.budgetCaptionRow}>
                  <Text style={styles.budgetCaption}>Budget: {formatINR(monthlyBudget)}</Text>
                  <Text style={[styles.budgetCaption, { color: budgetRemaining < 0 ? '#D65B83' : '#239D83' }]}>
                    {budgetRemaining >= 0 ? `${formatINR(budgetRemaining)} left` : `${formatINR(Math.abs(budgetRemaining))} over`}
                  </Text>
                </View>
                <View style={styles.financeMetricRow}>
                  <View style={styles.financeMetric}>
                    <Text style={styles.financeMetricLabel}>Income</Text>
                    <Text style={styles.financeMetricValue}>{formatINR(monthlyIncomeTotal)}</Text>
                  </View>
                  <View style={styles.financeMetric}>
                    <Text style={styles.financeMetricLabel}>Savings</Text>
                    <Text style={[styles.financeMetricValue, { color: monthlySavings >= 0 ? '#239D83' : '#D65B83' }]}>
                      {monthlySavings < 0 ? '-' : ''}{formatINR(monthlySavings)}
                    </Text>
                  </View>
                  <View style={styles.financeMetric}>
                    <Text style={styles.financeMetricLabel}>Pending bills</Text>
                    <Text style={styles.financeMetricValue}>{pendingBills.length}</Text>
                  </View>
                </View>
                <View style={styles.financeQuickRow}>
                  <TouchableOpacity onPress={() => { setBudgetInput(String(monthlyBudget)); setBudgetModalVisible(true); }} style={styles.financeQuickButton}>
                    <Ionicons name="options-outline" size={15} color="#7054E8" />
                    <Text style={styles.financeQuickText}>Set budget</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setFinanceModalVisible(true)} style={styles.financeQuickButton}>
                    <Ionicons name="receipt-outline" size={15} color="#7054E8" />
                    <Text style={styles.financeQuickText}>Transactions</Text>
                  </TouchableOpacity>
                </View>
                <View style={styles.financeDivider} />
                <View style={styles.financeTopRow}>
                  <Text style={styles.financeSubheading}>Upcoming reminders</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    {Platform.OS === 'web' && (
                      <TouchableOpacity
                        onPress={() => void enableReminderNotifications()}
                        accessibilityRole="button"
                        accessibilityLabel="Enable browser notifications"
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 6,
                          backgroundColor: '#7054E8',
                          paddingHorizontal: 11,
                          paddingVertical: 8,
                          borderRadius: 10,
                        }}
                      >
                        <Ionicons name="notifications-outline" size={14} color="#FFFFFF" />
                        <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '700' }}>
                          Enable notifications
                        </Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity onPress={openNewReminder}>
                      <Text style={styles.financeLink}>+ Add</Text>
                    </TouchableOpacity>
                  </View>
                </View>
                {upcomingReminders.length === 0 ? (
                  <Text style={styles.financeEmpty}>No upcoming reminders. Add one to keep track of important dates.</Text>
                ) : (
                  upcomingReminders.map(reminder => {
                    const overdue = isReminderOverdue(reminder);
                    return (
                    <View key={reminder.id} style={styles.financeListRow}>
                      <View style={[styles.financeListIcon, { backgroundColor: overdue ? '#FCEBF2' : '#F0ECFF' }]}>
                        <Ionicons name={reminder.type === 'bill' ? 'receipt-outline' : reminder.type === 'expiry' ? 'calendar-outline' : 'alarm-outline'} size={17} color={overdue ? '#D65B83' : '#7054E8'} />
                      </View>
                      <View style={styles.financeListText}>
                        <Text style={styles.financeListTitle} numberOfLines={1}>{reminder.title}</Text>
                        <Text style={styles.financeListDetail}>{overdue ? 'Overdue' : 'Due'} · {formatDateLabel(reminder.dueDate)} at {formatTimeLabel(reminder.dueTime)}{reminder.repeatEvery && reminder.repeatUnit ? ` · Repeats every ${reminder.repeatEvery} ${reminder.repeatUnit}${reminder.repeatEvery === 1 ? '' : 's'}` : ''}</Text>
                      </View>
                      <TouchableOpacity onPress={() => toggleReminder(reminder)} style={styles.financeDoneButton}>
                        <Ionicons name="checkmark" size={17} color="#239D83" />
                      </TouchableOpacity>
                    </View>
                    );
                  })
                )}
              </View>

              <View style={styles.sectionHeader}>
                <Text style={styles.sectionTitle}>Upcoming bills</Text>
                <Text style={styles.sectionSub}>Keep track of payments coming due</Text>
              </View>
              <View style={{ backgroundColor: '#FFFFFF', borderRadius: 18, padding: 16, marginBottom: 22, borderWidth: 1, borderColor: '#EEEAF8' }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <Text style={{ color: '#292342', fontSize: 14, fontWeight: '700' }}>Pending payments</Text>
                  <TouchableOpacity onPress={() => setPendingBillsModalVisible(true)}>
                    <Text style={styles.financeLink}>View all</Text>
                  </TouchableOpacity>
                </View>
                {upcomingBills.length === 0 ? (
                  <Text style={styles.financeEmpty}>No pending bills. You&apos;re all caught up!</Text>
                ) : upcomingBills.map(bill => {
                  const overdueDays = getBillOverdueDays(bill.dueDate);
                  return (
                    <View key={bill.id} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderTopWidth: 1, borderTopColor: '#F1EEF7' }}>
                      <View style={{ width: 36, height: 36, borderRadius: 12, backgroundColor: overdueDays > 0 ? '#FCEBF2' : '#FFF3E5', alignItems: 'center', justifyContent: 'center', marginRight: 11 }}>
                        <Ionicons name="receipt-outline" size={18} color={overdueDays > 0 ? '#D65B83' : '#E89B42'} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: '#292342', fontSize: 13, fontWeight: '700' }} numberOfLines={1}>{bill.title}</Text>
                        <Text style={{ color: overdueDays > 0 ? '#D65B83' : '#827C98', fontSize: 11, marginTop: 3 }}>
                          {!bill.dueDate ? 'Due date not set' : overdueDays > 0 ? `${overdueDays} day${overdueDays === 1 ? '' : 's'} overdue` : `Due ${formatDateLabel(bill.dueDate)}`}
                        </Text>
                      </View>
                      <Text style={{ color: '#292342', fontSize: 13, fontWeight: '700' }}>{formatINR(Number(bill.amount || 0))}</Text>
                    </View>
                  );
                })}
              </View>

              <View style={styles.sectionHeader}>
                <Text style={styles.sectionTitle}>Category budget snapshot</Text>
                <Text style={styles.sectionSub}>Your highest-used category budgets this month</Text>
              </View>
              <View style={{ backgroundColor: '#FFFFFF', borderRadius: 18, padding: 16, marginBottom: 22, borderWidth: 1, borderColor: '#EEEAF8' }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <Text style={{ color: '#292342', fontSize: 14, fontWeight: '700' }}>Budget usage</Text>
                  <TouchableOpacity onPress={() => setFinanceModalVisible(true)}>
                    <Text style={styles.financeLink}>Full report</Text>
                  </TouchableOpacity>
                </View>
                {dashboardCategoryBudgets.length === 0 ? (
                  <Text style={styles.financeEmpty}>No category budgets set yet. Add limits in Finance Overview.</Text>
                ) : dashboardCategoryBudgets.map(item => {
                  const percentage = item.amount / item.budget * 100;
                  const isOver = percentage >= 100;
                  const isNear = percentage >= 80;
                  return (
                    <View key={item.category} style={{ marginTop: 9 }}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                        <Text style={{ color: '#292342', fontSize: 12, fontWeight: '700' }}>{item.category}</Text>
                        <Text style={{ color: isOver ? '#D65B83' : isNear ? '#C17A20' : '#827C98', fontSize: 11, fontWeight: '600' }}>
                          {Math.round(percentage)}% · {formatINR(item.amount)} / {formatINR(item.budget)}
                        </Text>
                      </View>
                      <View style={styles.budgetTrack}>
                        <View style={[styles.budgetFill, { width: `${Math.min(100, Math.max(0, percentage))}%`, backgroundColor: isOver ? '#D65B83' : isNear ? '#E89B42' : '#7054E8' }]} />
                      </View>
                      <Text style={{ color: isOver ? '#D65B83' : '#9791AA', fontSize: 10, marginTop: 4 }}>
                        {isOver ? `Over by ${formatINR(item.amount - item.budget)}` : `${formatINR(item.budget - item.amount)} remaining`}
                      </Text>
                    </View>
                  );
                })}
              </View>

              <View style={styles.sectionHeader}>
                <Text style={styles.sectionTitle}>Document categories</Text>
                <Text style={styles.sectionSub}>Browse your documents by category</Text>
              </View>
              <View style={styles.categoryGrid}>
                {categoryTree.map(renderCategoryCard)}
                <TouchableOpacity style={styles.addCategoryCard} onPress={openCategoryEditor}>
                  <View style={styles.addCategoryIcon}>
                    <Ionicons name="add" size={27} color="#7054E8" />
                  </View>
                  <Text style={styles.categoryName}>Add Category</Text>
                  <Text style={styles.categoryCount}>Create your own folder</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.sectionHeader}>
                <Text style={styles.sectionTitle}>Quick actions</Text>
                <Text style={styles.sectionSub}>What would you like to do?</Text>
              </View>
              <View style={styles.actionsGrid}>
                <TouchableOpacity style={styles.actionCard} onPress={addDocument}>
                  <View style={[styles.actionIcon, { backgroundColor: '#F0ECFF' }]}>
                    <Ionicons name="cloud-upload-outline" size={25} color="#7054E8" />
                  </View>
                  <Text style={styles.actionTitle}>Add document</Text>
                  <Text style={styles.actionSub}>Save important files</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.actionCard} onPress={() => { resetBillForm(); setBillModalVisible(true); }}>
                  <View style={[styles.actionIcon, { backgroundColor: '#FFF3E5' }]}>
                    <Ionicons name="receipt-outline" size={25} color="#E89B42" />
                  </View>
                  <Text style={styles.actionTitle}>Add bill</Text>
                  <Text style={styles.actionSub}>Track your payments</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.actionCard} onPress={openAddExpense}>
                  <View style={[styles.actionIcon, { backgroundColor: '#E5F7F1' }]}>
                    <Ionicons name="wallet-outline" size={25} color="#239D83" />
                  </View>
                  <Text style={styles.actionTitle}>Add expense</Text>
                  <Text style={styles.actionSub}>Manage your spending</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.actionCard} onPress={openNewReminder}>
                  <View style={[styles.actionIcon, { backgroundColor: '#FCEBF2' }]}>
                    <Ionicons name="alarm-outline" size={25} color="#D65B83" />
                  </View>
                  <Text style={styles.actionTitle}>Set reminder</Text>
                  <Text style={styles.actionSub}>Never miss a task</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.actionCard} onPress={() => { resetIncomeForm(); setIncomeModalVisible(true); }}>
                  <View style={[styles.actionIcon, { backgroundColor: '#EAF4FC' }]}>
                    <Ionicons name="trending-up-outline" size={25} color="#3986C8" />
                  </View>
                  <Text style={styles.actionTitle}>Add income</Text>
                  <Text style={styles.actionSub}>Track money received</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.documentsHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.sectionTitle}>Recent documents</Text>
                  <Text style={styles.sectionSub}>Your important files in one place</Text>
                </View>
              </View>
              {loading ? (
                <Text style={styles.emptyText}>Loading documents...</Text>
              ) : filteredDocuments.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Ionicons name="document-outline" size={32} color="#A29DB4" />
                  <Text style={styles.emptyText}>
                    {search ? 'No documents found' : 'No documents saved yet. Add your first file!'}
                  </Text>
                </View>
              ) : (
                filteredDocuments.map(renderDocumentCard)
              )}
            </>
          ) : (
            <View style={styles.selectedCategoryScreen}>
              <TouchableOpacity
                style={styles.backButton}
                onPress={() => {
                  if (selectedSubcategory) {
                    setSelectedSubcategory(null);
                  } else {
                    setSelectedCategory(null);
                  }
                  setSearch('');
                }}
              >
                <Ionicons name="arrow-back" size={21} color="#7054E8" />
                <Text style={styles.backButtonText}>
                  {selectedSubcategory ? `Back to ${selectedCategory}` : 'Back to dashboard'}
                </Text>
              </TouchableOpacity>

              <View style={styles.categoryScreenHeading}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.selectedCategoryTitle}>
                    {selectedSubcategory || selectedCategory}
                  </Text>
                  <Text style={styles.sectionSub}>
                    {selectedSubcategory
                      ? `${visibleCategoryDocuments.length} documents in this subcategory`
                      : `${getCategoryCount(selectedCategory)} documents in this category`}
                  </Text>
                </View>
                <View style={styles.selectedCategoryIcon}>
                  <Ionicons
                    name={selectedSubcategory ? 'folder-outline' : (selectedCategoryItem?.icon as any) || 'folder-outline'}
                    size={27}
                    color={selectedCategoryItem?.color || '#7054E8'}
                  />
                </View>
              </View>

              {!selectedSubcategory && selectedCategoryItem && (
                <>
                  <TouchableOpacity
                    style={styles.categoryAddButton}
                    onPress={() => openSubcategoryEditor(selectedCategoryItem)}
                  >
                    <Ionicons name="folder-open-outline" size={19} color="#FFFFFF" />
                    <Text style={styles.categoryAddButtonText}>Add Subcategory</Text>
                  </TouchableOpacity>

                  {selectedCategoryItem.subcategories.length > 0 && (
                    <>
                      <View style={styles.categoryDocumentsHeader}>
                        <Text style={styles.sectionTitle}>Subcategories</Text>
                        <Text style={styles.sectionSub}>Open a folder to view its documents</Text>
                      </View>
                      <View style={styles.categoryGrid}>
                        {selectedCategoryItem.subcategories.map(subcategory =>
                          renderSubcategoryCard(selectedCategoryItem, subcategory)
                        )}
                      </View>
                    </>
                  )}

                  <TouchableOpacity style={[styles.categoryAddButton, { marginTop: 14 }]} onPress={addDocument}>
                    <Ionicons name="add" size={20} color="#FFFFFF" />
                    <Text style={styles.categoryAddButtonText}>Add document</Text>
                  </TouchableOpacity>

                  <View style={styles.categoryDocumentsHeader}>
                    <Text style={styles.sectionTitle}>Documents saved directly here</Text>
                    <Text style={styles.sectionSub}>Files without a subcategory</Text>
                  </View>
                </>
              )}

              {selectedSubcategory && (
                <TouchableOpacity style={styles.categoryAddButton} onPress={addDocument}>
                  <Ionicons name="add" size={20} color="#FFFFFF" />
                  <Text style={styles.categoryAddButtonText}>Add document</Text>
                </TouchableOpacity>
              )}

              {loading ? (
                <Text style={styles.emptyText}>Loading documents...</Text>
              ) : visibleCategoryDocuments.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Ionicons name="folder-open-outline" size={38} color="#A29DB4" />
                  <Text style={styles.emptyText}>
                    {selectedSubcategory
                      ? `No documents in ${selectedSubcategory} yet.`
                      : 'No documents saved directly in this category.'}
                  </Text>
                  {!selectedSubcategory && (
                    <Text style={styles.emptySubText}>
                      Add a document directly here or create a subcategory folder.
                    </Text>
                  )}
                </View>
              ) : (
                visibleCategoryDocuments.map(renderDocumentCard)
              )}
            </View>
          )}

          <Text style={styles.footer}>Made with care · LifeNest</Text>
        </View>
      </ScrollView>

      {/* Expense entry modal */}
      <Modal visible={expenseModalVisible} transparent animationType="slide" onRequestClose={() => setExpenseModalVisible(false)}>
        <KeyboardAvoidingView style={styles.modalBackdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[styles.modalCard, { maxHeight: '90%' }]}>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <View style={styles.nameModalIcon}><Ionicons name="wallet-outline" size={26} color="#239D83" /></View>
              <Text style={styles.modalTitle}>{editingExpenseId ? 'Edit expense' : 'Add expense'}</Text>
              <Text style={styles.modalSubtitle}>Record money you have spent. Expenses are included in your monthly totals.</Text>
              <Text style={styles.inputLabel}>AMOUNT (₹)</Text>
              <TextInput style={styles.nameInput} value={expenseAmount} onChangeText={setExpenseAmount} keyboardType="decimal-pad" placeholder="e.g. 450" />
              <Text style={styles.inputLabel}>CATEGORY</Text>
              <View style={styles.chipWrap}>
                {EXPENSE_CATEGORIES.map(category => (
                  <Pressable key={category} onPress={() => setExpenseCategory(category)} style={[styles.choiceChip, expenseCategory === category && styles.choiceChipSelected]}>
                    <Text style={[styles.choiceChipText, expenseCategory === category && styles.choiceChipTextSelected]}>{category}</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.inputLabel}>DESCRIPTION</Text>
              <TextInput style={styles.nameInput} value={expenseDescription} onChangeText={setExpenseDescription} placeholder="e.g. Weekly groceries" />
              <Text style={styles.inputLabel}>DATE</Text>
              <TextInput style={styles.nameInput} value={expenseDate} onChangeText={setExpenseDate} placeholder="YYYY-MM-DD" />
              <Text style={styles.helperText}>You can also enter the date as DD/MM/YYYY.</Text>
              <TouchableOpacity style={styles.continueButton} onPress={saveExpense}>
                <Text style={styles.continueButtonText}>{editingExpenseId ? 'Update Expense' : 'Save Expense'}</Text>
                <Ionicons name="checkmark" size={18} color="#FFFFFF" />
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalCancel} onPress={() => { setExpenseModalVisible(false); resetExpenseForm(); }}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Income entry modal */}
      <Modal visible={incomeModalVisible} transparent animationType="slide" onRequestClose={() => { setIncomeModalVisible(false); resetIncomeForm(); }}>
        <KeyboardAvoidingView style={styles.modalBackdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[styles.modalCard, { maxHeight: '90%' }]}>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <View style={styles.nameModalIcon}><Ionicons name="trending-up-outline" size={26} color="#3986C8" /></View>
              <Text style={styles.modalTitle}>{editingIncomeId ? 'Edit income' : 'Add income'}</Text>
              <Text style={styles.modalSubtitle}>Track salary, freelance payments or any other money received.</Text>
              <Text style={styles.inputLabel}>AMOUNT (₹)</Text>
              <TextInput style={styles.nameInput} value={incomeAmount} onChangeText={setIncomeAmount} keyboardType="decimal-pad" placeholder="e.g. 30000" />
              <Text style={styles.inputLabel}>INCOME CATEGORY</Text>
              <View style={styles.chipWrap}>
                {INCOME_SOURCES.map(source => (
                  <Pressable key={source} onPress={() => setIncomeSource(source)} style={[styles.choiceChip, incomeSource === source && styles.choiceChipSelected]}>
                    <Text style={[styles.choiceChipText, incomeSource === source && styles.choiceChipTextSelected]}>{source}</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.inputLabel}>SOURCE / CUSTOM CATEGORY</Text>
              <TextInput style={styles.nameInput} value={incomeSource} onChangeText={setIncomeSource} placeholder="e.g. Rent, Gift, Pension" />
              <Text style={styles.inputLabel}>DESCRIPTION (OPTIONAL)</Text>
              <TextInput style={styles.nameInput} value={incomeDescription} onChangeText={setIncomeDescription} placeholder="Additional details" />
              <Text style={styles.inputLabel}>DATE</Text>
              <TextInput style={styles.nameInput} value={incomeDate} onChangeText={setIncomeDate} placeholder="YYYY-MM-DD" />
              <Text style={styles.helperText}>You can also enter the date as DD/MM/YYYY.</Text>
              <TouchableOpacity style={styles.continueButton} onPress={saveIncome}>
                <Text style={styles.continueButtonText}>{editingIncomeId ? 'Update Income' : 'Save Income'}</Text><Ionicons name="checkmark" size={18} color="#FFFFFF" />
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalCancel} onPress={() => { setIncomeModalVisible(false); resetIncomeForm(); }}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Bill tracking modal */}
      <Modal visible={billModalVisible} transparent animationType="slide" onRequestClose={() => { setBillModalVisible(false); resetBillForm(); }}>
        <KeyboardAvoidingView style={styles.modalBackdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.modalCard}>
            <View style={styles.nameModalIcon}><Ionicons name="receipt-outline" size={26} color="#E89B42" /></View>
            <Text style={styles.modalTitle}>{editingBillId ? 'Edit bill' : 'Add a bill'}</Text>
            <Text style={styles.modalSubtitle}>Track an unpaid bill. Mark it as paid later to add it to your expenses automatically.</Text>
            <Text style={styles.inputLabel}>BILL NAME</Text>
            <TextInput style={styles.nameInput} value={billTitle} onChangeText={setBillTitle} placeholder="e.g. Electricity bill" />
            <Text style={styles.inputLabel}>PROVIDER (OPTIONAL)</Text>
            <TextInput style={styles.nameInput} value={billProvider} onChangeText={setBillProvider} placeholder="e.g. Electricity provider" />
            <Text style={styles.inputLabel}>AMOUNT (₹)</Text>
            <TextInput style={styles.nameInput} value={billAmount} onChangeText={setBillAmount} keyboardType="decimal-pad" placeholder="e.g. 1250" />
            <Text style={styles.inputLabel}>DUE DATE (OPTIONAL)</Text>
            <TextInput style={styles.nameInput} value={billDueDate} onChangeText={setBillDueDate} placeholder="YYYY-MM-DD" />
            <Text style={styles.inputLabel}>REPEAT BILL</Text>
            <View style={styles.chipWrap}>
              {([
                ['once', 'One-time'], ['monthly', 'Monthly'], ['quarterly', 'Every 3 months'],
                ['halfYearly', 'Every 6 months'], ['yearly', 'Yearly'], ['custom', 'Custom'],
              ] as [BillRepeatPreset, string][]).map(([value, label]) => (
                <TouchableOpacity key={value} style={[styles.choiceChip, billRepeatPreset === value && styles.choiceChipSelected]} onPress={() => setBillRepeatPreset(value)}>
                  <Text style={[styles.choiceChipText, billRepeatPreset === value && styles.choiceChipTextSelected]}>{label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            {billRepeatPreset === 'custom' && (
              <View style={{ marginTop: 3, marginBottom: 10 }}>
                <Text style={styles.inputLabel}>REPEAT EVERY</Text>
                <TextInput style={styles.nameInput} value={billCustomRepeatEvery} onChangeText={setBillCustomRepeatEvery} keyboardType="number-pad" placeholder="e.g. 2" />
                <View style={styles.chipWrap}>
                  {(['day', 'week', 'month'] as RepeatUnit[]).map(unit => (
                    <TouchableOpacity key={unit} style={[styles.choiceChip, billCustomRepeatUnit === unit && styles.choiceChipSelected]} onPress={() => setBillCustomRepeatUnit(unit)}>
                      <Text style={[styles.choiceChipText, billCustomRepeatUnit === unit && styles.choiceChipTextSelected]}>{unit === 'day' ? 'Days' : unit === 'week' ? 'Weeks' : 'Months'}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            )}
            <Text style={styles.helperText}>The next bill is created when you mark the current recurring bill as paid.</Text>
            <Text style={styles.inputLabel}>NOTES (OPTIONAL)</Text>
            <TextInput style={styles.nameInput} value={billNotes} onChangeText={setBillNotes} placeholder="Account number or other details" />
            <TouchableOpacity style={styles.continueButton} onPress={saveBill}>
              <Text style={styles.continueButtonText}>{editingBillId ? 'Update Bill' : 'Save Bill'}</Text><Ionicons name="checkmark" size={18} color="#FFFFFF" />
            </TouchableOpacity>
            <TouchableOpacity style={styles.modalCancel} onPress={() => { setBillModalVisible(false); resetBillForm(); }}>
              <Text style={styles.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Reminder modal */}
      <Modal visible={reminderModalVisible} transparent animationType="slide" onRequestClose={closeReminderModal}>
        <KeyboardAvoidingView style={styles.modalBackdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.modalCard}>
            <View style={styles.nameModalIcon}><Ionicons name="alarm-outline" size={26} color="#D65B83" /></View>
            <Text style={styles.modalTitle}>Set a reminder</Text>
            <Text style={styles.modalSubtitle}>Create a reminder for bills, renewals, appointments or household tasks.</Text>
            <Text style={styles.inputLabel}>REMINDER</Text>
            <TextInput style={styles.nameInput} value={reminderTitle} onChangeText={setReminderTitle} placeholder="e.g. Renew vehicle insurance" />
            <Text style={styles.inputLabel}>DATE</Text>
            <TextInput style={styles.nameInput} value={reminderDate} onChangeText={setReminderDate} placeholder="YYYY-MM-DD" />
            <Text style={styles.inputLabel}>REMINDER TIME</Text>
            {Platform.OS === 'web' ? (
              <View style={[styles.nameInput, { paddingVertical: 4, justifyContent: 'center' }]}>
                {createElement('input' as any, {
                  type: 'time',
                  value: reminderTime,
                  onChange: (event: any) => setReminderTime(event.target.value),
                  'aria-label': 'Choose reminder time',
                  style: { width: '100%', height: 40, border: 'none', outline: 'none', background: 'transparent', color: '#29243B', fontSize: 16, fontFamily: 'inherit', cursor: 'pointer' },
                } as any)}
              </View>
            ) : (
              <TouchableOpacity style={[styles.nameInput, { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]} onPress={() => setShowReminderTimePicker(value => !value)}>
                <Text style={{ color: '#29243B', fontSize: 15 }}>{formatTimeLabel(reminderTime)}</Text>
                <Ionicons name="time-outline" size={19} color="#7054E8" />
              </TouchableOpacity>
            )}
            {Platform.OS !== 'web' && showReminderTimePicker && (
              <View style={{ backgroundColor: '#F8F6FC', borderRadius: 14, padding: 8, marginTop: 8, marginBottom: 10 }}>
                <DateTimePicker
                  value={getTimePickerValue(reminderTime)}
                  mode="time"
                  is24Hour={false}
                  display={Platform.OS === 'ios' ? 'spinner' : 'default'}
                  presentation={Platform.OS === 'android' ? 'dialog' : undefined}
                  onValueChange={(_, selectedDate) => {
                    if (selectedDate) setReminderTime(formatTimeValue(selectedDate));
                    if (Platform.OS === 'android') setShowReminderTimePicker(false);
                  }}
                  onDismiss={() => setShowReminderTimePicker(false)}
                  accentColor="#7054E8"
                />
                {Platform.OS === 'ios' && (
                  <TouchableOpacity style={{ alignSelf: 'flex-end', paddingHorizontal: 14, paddingVertical: 8 }} onPress={() => setShowReminderTimePicker(false)}>
                    <Text style={{ color: '#7054E8', fontWeight: '700' }}>Done</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
            <Text style={styles.inputLabel}>NOTES (OPTIONAL)</Text>
            <TextInput style={styles.nameInput} value={reminderNotes} onChangeText={setReminderNotes} placeholder="Add useful details" />
            <TouchableOpacity style={[styles.continueButton, isSavingReminder && { opacity: 0.6 }]} onPress={saveReminder} disabled={isSavingReminder}>
              <Text style={styles.continueButtonText}>{isSavingReminder ? 'Saving...' : 'Save Reminder'}</Text><Ionicons name={isSavingReminder ? 'time-outline' : 'checkmark'} size={18} color="#FFFFFF" />
            </TouchableOpacity>
            <TouchableOpacity style={styles.modalCancel} onPress={closeReminderModal}>
              <Text style={styles.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Reminder time for a scanned bill */}
      <Modal visible={billReminderModalVisible} transparent animationType="slide" onRequestClose={() => setBillReminderModalVisible(false)}>
        <KeyboardAvoidingView style={styles.modalBackdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[styles.modalCard, { maxHeight: '90%' }]}>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <View style={styles.nameModalIcon}><Ionicons name="receipt-outline" size={26} color="#D65B83" /></View>
            <Text style={styles.modalTitle}>Set bill reminder</Text>
            <Text style={styles.modalSubtitle}>Choose when LifeNest should notify you about this bill.</Text>
            <Text style={styles.inputLabel}>BILL AMOUNT (₹)</Text>
            <TextInput
              style={styles.nameInput}
              value={billReminderAmount}
              onChangeText={setBillReminderAmount}
              keyboardType="decimal-pad"
              placeholder="Enter bill amount"
            />
            <Text style={styles.inputLabel}>BILL DUE DATE</Text>
            {Platform.OS === 'web' ? (
              <View style={[styles.nameInput, { paddingVertical: 4, justifyContent: 'center' }]}>
                {createElement('input' as any, {
                  type: 'date',
                  value: normalizeDateInput(billReminderDueDate) || getLocalDateString(),
                  onChange: (event: any) => setBillReminderDueDate(event.target.value),
                  'aria-label': 'Choose bill due date',
                  style: { width: '100%', height: 40, border: 'none', outline: 'none', background: 'transparent', color: '#29243B', fontSize: 16, fontFamily: 'inherit' },
                } as any)}
              </View>
            ) : (
              <>
                <TouchableOpacity style={[styles.nameInput, { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]} onPress={() => setShowBillReminderDatePicker(value => !value)}>
                  <Text style={{ color: '#29243B', fontSize: 15 }}>{formatDateLabel(billReminderDueDate)}</Text>
                  <Ionicons name="calendar-outline" size={19} color="#7054E8" />
                </TouchableOpacity>
                {showBillReminderDatePicker && (
                  <View style={{ backgroundColor: '#F8F6FC', borderRadius: 14, padding: 8, marginTop: 8, marginBottom: 10 }}>
                    <DateTimePicker
                      value={combineReminderDateTime(billReminderDueDate, '09:00')}
                      mode="date"
                      display={Platform.OS === 'ios' ? 'spinner' : 'default'}
                      presentation={Platform.OS === 'android' ? 'dialog' : undefined}
                      onValueChange={(_, selectedDate) => {
                        if (selectedDate) setBillReminderDueDate(getLocalDateString(selectedDate));
                        if (Platform.OS === 'android') setShowBillReminderDatePicker(false);
                      }}
                      onDismiss={() => setShowBillReminderDatePicker(false)}
                      accentColor="#7054E8"
                    />
                    {Platform.OS === 'ios' && (
                      <TouchableOpacity style={{ alignSelf: 'flex-end', paddingHorizontal: 14, paddingVertical: 8 }} onPress={() => setShowBillReminderDatePicker(false)}>
                        <Text style={{ color: '#7054E8', fontWeight: '700' }}>Done</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                )}
              </>
            )}
            <Text style={styles.helperText}>The extracted due date is prefilled when available. Check or change it before tracking.</Text>
            <Text style={styles.inputLabel}>REMINDER TIME</Text>
            {Platform.OS === 'web' ? (
              <View style={[styles.nameInput, { paddingVertical: 4, justifyContent: 'center' }]}>
                {createElement('input' as any, {
                  type: 'time',
                  value: billReminderTime,
                  onChange: (event: any) => setBillReminderTime(event.target.value),
                  'aria-label': 'Choose bill reminder time',
                  style: { width: '100%', height: 40, border: 'none', outline: 'none', background: 'transparent', color: '#29243B', fontSize: 16, fontFamily: 'inherit', cursor: 'pointer' },
                } as any)}
              </View>
            ) : (
              <TouchableOpacity style={[styles.nameInput, { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }]} onPress={() => setShowBillReminderTimePicker(value => !value)}>
                <Text style={{ color: '#29243B', fontSize: 15 }}>{formatTimeLabel(billReminderTime)}</Text>
                <Ionicons name="time-outline" size={19} color="#7054E8" />
              </TouchableOpacity>
            )}
            {Platform.OS !== 'web' && showBillReminderTimePicker && (
              <View style={{ backgroundColor: '#F8F6FC', borderRadius: 14, padding: 8, marginTop: 8, marginBottom: 10 }}>
                <DateTimePicker
                  value={getTimePickerValue(billReminderTime)}
                  mode="time"
                  is24Hour={false}
                  display={Platform.OS === 'ios' ? 'spinner' : 'default'}
                  presentation={Platform.OS === 'android' ? 'dialog' : undefined}
                  onValueChange={(_, selectedDate) => {
                    if (selectedDate) setBillReminderTime(formatTimeValue(selectedDate));
                    if (Platform.OS === 'android') setShowBillReminderTimePicker(false);
                  }}
                  onDismiss={() => setShowBillReminderTimePicker(false)}
                  accentColor="#7054E8"
                />
                {Platform.OS === 'ios' && (
                  <TouchableOpacity style={{ alignSelf: 'flex-end', paddingHorizontal: 14, paddingVertical: 8 }} onPress={() => setShowBillReminderTimePicker(false)}>
                    <Text style={{ color: '#7054E8', fontWeight: '700' }}>Done</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
            <Text style={styles.helperText}>Default time is 9:00 AM. You can change it before tracking the bill.</Text>
            <Text style={styles.inputLabel}>REPEAT REMINDER</Text>
            <View style={styles.chipWrap}>
              {([
                ['once', 'One-time'], ['monthly', 'Monthly'], ['quarterly', 'Every 3 months'],
                ['halfYearly', 'Every 6 months'], ['yearly', 'Yearly'], ['custom', 'Custom'],
              ] as [BillRepeatPreset, string][]).map(([value, label]) => (
                <TouchableOpacity key={value} style={[styles.choiceChip, billRepeatPreset === value && styles.choiceChipSelected]} onPress={() => setBillRepeatPreset(value)}>
                  <Text style={[styles.choiceChipText, billRepeatPreset === value && styles.choiceChipTextSelected]}>{label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            {billRepeatPreset === 'custom' && (
              <View style={{ marginTop: 3, marginBottom: 10 }}>
                <Text style={styles.inputLabel}>REPEAT EVERY</Text>
                <TextInput
                  style={styles.nameInput}
                  value={billCustomRepeatEvery}
                  onChangeText={setBillCustomRepeatEvery}
                  keyboardType="number-pad"
                  placeholder="e.g. 45"
                />
                <View style={styles.chipWrap}>
                  {(['day', 'week', 'month'] as RepeatUnit[]).map(unit => (
                    <TouchableOpacity key={unit} style={[styles.choiceChip, billCustomRepeatUnit === unit && styles.choiceChipSelected]} onPress={() => setBillCustomRepeatUnit(unit)}>
                      <Text style={[styles.choiceChipText, billCustomRepeatUnit === unit && styles.choiceChipTextSelected]}>{unit === 'day' ? 'Days' : unit === 'week' ? 'Weeks' : 'Months'}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <Text style={styles.helperText}>Examples: every 45 days, every 2 weeks, or every 3 months.</Text>
              </View>
            )}
            <Text style={styles.helperText}>After each recurring reminder, mark it done to move to the next date. Mark the bill as paid to stop all future reminders.</Text>
            <TouchableOpacity
              style={[styles.continueButton, isSavingBillReminder && { opacity: 0.65 }]}
              onPress={saveScannedBillWithReminder}
              disabled={isSavingBillReminder}
            >
              {isSavingBillReminder && <ActivityIndicator size="small" color="#FFFFFF" />}
              <Text style={styles.continueButtonText}>
                {isSavingBillReminder ? 'Saving bill and reminder...' : 'Track Bill & Set Reminder'}
              </Text>
              {!isSavingBillReminder && <Ionicons name="checkmark" size={18} color="#FFFFFF" />}
            </TouchableOpacity>
            <TouchableOpacity style={styles.modalCancel} onPress={() => { setBillReminderModalVisible(false); setShowBillReminderDatePicker(false); setShowBillReminderTimePicker(false); setPendingBillDocument(null); }}>
              <Text style={styles.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Monthly budget modal */}
      <Modal visible={budgetModalVisible} transparent animationType="fade" onRequestClose={() => setBudgetModalVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.nameModalIcon}><Ionicons name="options-outline" size={26} color="#7054E8" /></View>
            <Text style={styles.modalTitle}>Monthly budget</Text>
            <Text style={styles.modalSubtitle}>Set the amount you plan to spend each month. This is separate from your income and savings.</Text>
            <Text style={styles.inputLabel}>BUDGET AMOUNT (₹)</Text>
            <TextInput style={styles.nameInput} value={budgetInput} onChangeText={setBudgetInput} keyboardType="decimal-pad" placeholder="20000" />
            <TouchableOpacity style={styles.continueButton} onPress={saveBudget}>
              <Text style={styles.continueButtonText}>Update Budget</Text><Ionicons name="checkmark" size={18} color="#FFFFFF" />
            </TouchableOpacity>
            <TouchableOpacity style={styles.modalCancel} onPress={() => setBudgetModalVisible(false)}>
              <Text style={styles.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Category-wise monthly budget editor */}
      <Modal visible={categoryBudgetModalVisible} transparent animationType="slide" onRequestClose={() => setCategoryBudgetModalVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '88%' }]}>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>Category budgets</Text>
              <Text style={styles.modalSubtitle}>Set a monthly spending limit for each category. Leave a field blank if you do not want a limit for that category.</Text>
              {Object.keys(categoryBudgetDraft).map(category => (
                <View key={category} style={{ marginBottom: 12 }}>
                  <Text style={styles.inputLabel}>{category.toUpperCase()} (₹)</Text>
                  <TextInput
                    style={styles.nameInput}
                    value={categoryBudgetDraft[category] ?? ''}
                    onChangeText={value => setCategoryBudgetDraft(previous => ({ ...previous, [category]: value }))}
                    keyboardType="decimal-pad"
                    placeholder="No limit"
                  />
                </View>
              ))}
              <Text style={styles.helperText}>LifeNest will alert you when spending reaches 80% of a category limit and again when the limit is exceeded.</Text>
              <TouchableOpacity style={styles.continueButton} onPress={saveCategoryBudgets}>
                <Text style={styles.continueButtonText}>Save All Category Budgets</Text><Ionicons name="checkmark" size={18} color="#FFFFFF" />
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalCancel} onPress={() => setCategoryBudgetModalVisible(false)}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Dedicated Pending Bills modal */}
      <Modal
        visible={pendingBillsModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setPendingBillsModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '90%' }]}>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <View style={{ flex: 1, paddingRight: 12 }}>
                  <Text style={styles.modalTitle}>Pending bills</Text>
                  <Text style={styles.modalSubtitle}>View bill details, due dates and linked reminders.</Text>
                </View>
                <TouchableOpacity
                  onPress={() => setPendingBillsModalVisible(false)}
                  style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: '#F0ECFF', alignItems: 'center', justifyContent: 'center' }}
                >
                  <Ionicons name="close" size={21} color="#7054E8" />
                </TouchableOpacity>
              </View>

              <View style={{ backgroundColor: '#FFF3E5', borderRadius: 14, padding: 14, marginBottom: 14 }}>
                <Text style={{ color: '#A66A1F', fontSize: 12, fontWeight: '600' }}>TOTAL UNPAID</Text>
                <Text style={{ color: '#292342', fontSize: 24, fontWeight: '800', marginTop: 3 }}>
                  {formatINR(pendingBills.reduce((sum, bill) => sum + Number(bill.amount || 0), 0))}
                </Text>
                <Text style={{ color: '#8B6B45', fontSize: 12, marginTop: 2 }}>{pendingBills.length} bill{pendingBills.length === 1 ? '' : 's'} awaiting payment</Text>
              </View>

              {overdueBills.length > 0 && (
                <View style={{ backgroundColor: '#FDECEC', borderRadius: 14, padding: 14, marginBottom: 14 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Text style={{ color: '#B42332', fontSize: 12, fontWeight: '800' }}>OVERDUE BILLS</Text>
                    <Text style={{ color: '#B42332', fontSize: 12, fontWeight: '700' }}>{overdueBills.length} overdue</Text>
                  </View>
                  <Text style={{ color: '#292342', fontSize: 22, fontWeight: '800', marginTop: 4 }}>{formatINR(overdueBillTotal)}</Text>
                  <Text style={{ color: '#9B4B55', fontSize: 11, marginTop: 2 }}>Unpaid bills past their due date</Text>
                </View>
              )}

              {pendingBills.length === 0 ? (
                <View style={{ alignItems: 'center', paddingVertical: 30, paddingHorizontal: 16 }}>
                  <Ionicons name="checkmark-circle-outline" size={46} color="#239D83" />
                  <Text style={{ color: '#292342', fontSize: 16, fontWeight: '700', marginTop: 10 }}>All caught up!</Text>
                  <Text style={styles.financeEmpty}>You do not have any pending bills right now.</Text>
                </View>
              ) : [...overdueBills, ...nonOverduePendingBills].map(bill => {
                const linkedReminder = reminders.find(item => item.linkedBillId === bill.id);
                return (
                  <View key={bill.id}>
                    {(bill.id === overdueBills[0]?.id && overdueBills.length > 0) && (
                      <Text style={{ color: '#B42332', fontSize: 12, fontWeight: '800', marginBottom: 8, marginTop: 2 }}>OVERDUE</Text>
                    )}
                    {(bill.id === nonOverduePendingBills[0]?.id && overdueBills.length > 0) && (
                      <Text style={{ color: '#7054E8', fontSize: 12, fontWeight: '800', marginBottom: 8, marginTop: 6 }}>UPCOMING / OTHER PENDING BILLS</Text>
                    )}
                    <View style={{ borderWidth: 1, borderColor: getBillOverdueDays(bill.dueDate) > 0 ? '#F2C8CC' : '#EEEAF7', borderRadius: 15, padding: 14, marginBottom: 12, backgroundColor: '#FFFFFF' }}>
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' }}>
                      <View style={{ flex: 1, paddingRight: 10 }}>
                        <Text style={{ color: '#292342', fontSize: 16, fontWeight: '700' }}>{bill.title}</Text>
                        {!!bill.provider && <Text style={{ color: '#827C98', fontSize: 12, marginTop: 3 }}>{bill.provider}</Text>}
                      </View>
                      <Text style={{ color: '#D58A2D', fontSize: 16, fontWeight: '800' }}>{formatINR(bill.amount)}</Text>
                    </View>

                    <View style={{ backgroundColor: '#F8F6FC', borderRadius: 10, padding: 11, marginTop: 12 }}>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 7 }}>
                        <Text style={styles.financeListDetail}>Payment status</Text>
                        <Text style={{ color: '#D58A2D', fontSize: 12, fontWeight: '700' }}>Pending</Text>
                      </View>
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 7 }}>
                        <Text style={styles.financeListDetail}>Due date</Text>
                        <View style={{ alignItems: 'flex-end' }}>
                          <Text style={{ color: getBillOverdueDays(bill.dueDate) > 0 ? '#B42332' : '#292342', fontSize: 12, fontWeight: '700' }}>
                            {bill.dueDate ? formatDateLabel(bill.dueDate) : 'Not set'}
                          </Text>
                          {getBillOverdueDays(bill.dueDate) > 0 && (
                            <Text style={{ color: '#B42332', fontSize: 11, fontWeight: '700', marginTop: 2 }}>
                              Overdue by {getBillOverdueDays(bill.dueDate)} day{getBillOverdueDays(bill.dueDate) === 1 ? '' : 's'}
                            </Text>
                          )}
                        </View>
                      </View>
                      {!!bill.notes && <Text style={{ color: '#827C98', fontSize: 12, marginTop: 2 }}>Notes: {bill.notes}</Text>}
                    </View>

                    <View style={{ marginTop: 12, padding: 11, borderRadius: 10, backgroundColor: linkedReminder && !linkedReminder.completed ? '#F0ECFF' : '#F7F6FA' }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 5 }}>
                        <Ionicons name="alarm-outline" size={16} color="#7054E8" />
                        <Text style={{ color: '#292342', fontSize: 12, fontWeight: '700', marginLeft: 6 }}>Linked reminder</Text>
                      </View>
                      {linkedReminder ? (
                        <>
                          <Text style={{ color: '#51496B', fontSize: 12 }}>{linkedReminder.title}</Text>
                          <Text style={{ color: '#827C98', fontSize: 11, marginTop: 3 }}>
                            {formatDateLabel(linkedReminder.dueDate)} at {formatTimeLabel(linkedReminder.dueTime || '09:00')}
                            {linkedReminder.repeatEvery && linkedReminder.repeatUnit ? ` · Repeats every ${linkedReminder.repeatEvery} ${linkedReminder.repeatUnit}${linkedReminder.repeatEvery === 1 ? '' : 's'}` : ' · One-time reminder'}
                          </Text>
                          <Text style={{ color: linkedReminder.completed ? '#239D83' : '#7054E8', fontSize: 11, fontWeight: '600', marginTop: 4 }}>
                            {linkedReminder.completed ? 'Reminder completed' : 'Reminder active'}
                          </Text>
                        </>
                      ) : (
                        <Text style={{ color: '#827C98', fontSize: 12 }}>No linked reminder was created for this bill.</Text>
                      )}
                    </View>

                    <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 13, gap: 9 }}>
                      <TouchableOpacity
                        onPress={() => markBillPaid(bill)}
                        style={{ flex: 1, minHeight: 42, borderRadius: 10, backgroundColor: '#239D83', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 }}
                      >
                        <Ionicons name="checkmark-circle-outline" size={17} color="#FFFFFF" />
                        <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '700', marginLeft: 6 }}>Mark as Paid</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => deleteBill(bill)}
                        style={{ minHeight: 42, borderRadius: 10, borderWidth: 1, borderColor: '#F1D5DF', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 13 }}
                      >
                        <Ionicons name="trash-outline" size={17} color="#D65B83" />
                        <Text style={{ color: '#D65B83', fontSize: 12, fontWeight: '700', marginLeft: 5 }}>Delete</Text>
                      </TouchableOpacity>
                    </View>
                    </View>
                  </View>
                );
              })}

              <TouchableOpacity style={styles.modalCancel} onPress={() => setPendingBillsModalVisible(false)}>
                <Text style={styles.modalCancelText}>Close</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Finance history and analytics modal */}
      <Modal visible={financeModalVisible} transparent animationType="slide" onRequestClose={() => setFinanceModalVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '92%' }]}>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>Finance overview</Text>
              <Text style={styles.modalSubtitle}>Monthly totals for {new Date().toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}.</Text>
              <View style={styles.financeAnalyticsCard}>
                {[
                  { label: 'Income', value: formatINR(monthlyIncomeTotal), color: '#239D83' },
                  { label: 'Expenses', value: formatINR(monthlyExpenseTotal), color: '#292342' },
                  { label: 'Savings (income − expenses)', value: `${monthlySavings < 0 ? '-' : ''}${formatINR(monthlySavings)}`, color: monthlySavings >= 0 ? '#239D83' : '#D65B83' },
                  { label: 'Budget remaining', value: `${budgetRemaining < 0 ? '-' : ''}${formatINR(budgetRemaining)}`, color: budgetRemaining >= 0 ? '#239D83' : '#D65B83' },
                ].map(row => (
                  <View key={row.label} style={styles.financeAnalyticsRow}>
                    <Text style={styles.financeMetricLabel}>{row.label}</Text>
                    <Text style={[styles.financeAnalyticsValue, { color: row.color }]}>{row.value}</Text>
                  </View>
                ))}
                <TouchableOpacity style={styles.financeSetBudgetButton} onPress={() => {
                  setBudgetInput(String(monthlyBudget)); setFinanceModalVisible(false); setBudgetModalVisible(true);
                }}>
                  <Text style={styles.financeSetBudgetText}>Change monthly budget</Text>
                </TouchableOpacity>
              </View>

              <TouchableOpacity
                activeOpacity={0.82}
                onPress={() => { setReportMonthKey(currentMonthKey); setMonthlyReportVisible(true); }}
                style={{ backgroundColor: '#F0ECFF', borderRadius: 14, padding: 15, marginTop: 15, marginBottom: 18, flexDirection: 'row', alignItems: 'center' }}
              >
                <View style={{ width: 42, height: 42, borderRadius: 12, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', marginRight: 12 }}>
                  <Ionicons name="stats-chart-outline" size={22} color="#7054E8" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: '#292342', fontSize: 14, fontWeight: '800' }}>Monthly Analysis & Expense Trends</Text>
                  <Text style={{ color: '#77718F', fontSize: 11, marginTop: 3 }}>Compare months, categories, income and savings</Text>
                </View>
                <Ionicons name="chevron-forward" size={19} color="#7054E8" />
              </TouchableOpacity>

              <View style={styles.financeModalHeader}>
                <Text style={styles.dynamicFieldsTitle}>Category-wise spending report</Text>
                <TouchableOpacity onPress={openCategoryBudgetEditor}>
                  <Text style={styles.financeLink}>Manage budgets</Text>
                </TouchableOpacity>
              </View>
              {categorySpending.length === 0 ? <Text style={styles.financeEmpty}>No expenses recorded for this month yet. Set category budgets to start tracking.</Text> :
                categorySpending.map(item => {
                  const percentage = item.budget > 0 ? item.amount / item.budget * 100 : 0;
                  const overBudget = item.budget > 0 && item.amount >= item.budget;
                  const nearLimit = item.budget > 0 && item.amount >= item.budget * 0.8;
                  return (
                    <View key={item.category} style={styles.categorySpendRow}>
                      <View style={styles.categorySpendHeader}>
                        <Text style={styles.financeListTitle}>{item.category}</Text>
                        <Text style={styles.financeListDetail}>{formatINR(item.amount)}{item.budget > 0 ? ` / ${formatINR(item.budget)}` : ''}</Text>
                      </View>
                      <View style={styles.budgetTrack}>
                        <View style={[styles.budgetFill, {
                          width: `${item.budget > 0 ? Math.min(100, percentage) : (monthlyExpenseTotal > 0 ? item.amount / monthlyExpenseTotal * 100 : 0)}%`,
                          backgroundColor: overBudget ? '#D65B83' : nearLimit ? '#E89B42' : '#7054E8',
                        }]} />
                      </View>
                      <Text style={[styles.financeListDetail, { marginTop: 4, color: overBudget ? '#D65B83' : nearLimit ? '#C17A20' : '#9791AA' }]}>
                        {item.budget > 0
                          ? (overBudget ? `Over budget by ${formatINR(item.amount - item.budget)}` : `${formatINR(item.budget - item.amount)} remaining · ${Math.round(percentage)}% used`)
                          : 'No category limit set'}
                      </Text>
                    </View>
                  );
                })
              }

              <View style={styles.financeModalHeader}>
                <Text style={styles.dynamicFieldsTitle}>Expense history</Text>
                <TouchableOpacity onPress={() => { setFinanceModalVisible(false); openAddExpense(); }}><Text style={styles.financeLink}>+ Add</Text></TouchableOpacity>
              </View>
              {expenses.length === 0 ? <Text style={styles.financeEmpty}>Your expenses will appear here.</Text> :
                expenses.slice(0, 20).map(expense => (
                  <View key={expense.id} style={styles.historyRow}>
                    <View style={styles.financeListText}>
                      <Text style={styles.financeListTitle}>{expense.description}</Text>
                      <Text style={styles.financeListDetail}>{expense.category} · {formatDateLabel(expense.date)}</Text>
                    </View>
                    <Text style={styles.historyAmount}>{formatINR(expense.amount)}</Text>
                    <TouchableOpacity style={styles.historyIconButton} onPress={() => { setFinanceModalVisible(false); openEditExpense(expense); }}>
                      <Ionicons name="create-outline" size={18} color="#7054E8" />
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.historyIconButton} onPress={() => deleteExpense(expense)}>
                      <Ionicons name="trash-outline" size={18} color="#D65B83" />
                    </TouchableOpacity>
                  </View>
                ))
              }

              <View style={styles.financeModalHeader}>
                <Text style={styles.dynamicFieldsTitle}>Income history</Text>
                <TouchableOpacity onPress={() => { setFinanceModalVisible(false); resetIncomeForm(); setIncomeModalVisible(true); }}><Text style={styles.financeLink}>+ Add</Text></TouchableOpacity>
              </View>
              {incomes.length === 0 ? <Text style={styles.financeEmpty}>Your income records will appear here.</Text> :
                incomes.map(income => (
                  <View key={income.id} style={styles.historyRow}>
                    <View style={styles.financeListText}>
                      <Text style={styles.financeListTitle}>{income.source}</Text>
                      <Text style={styles.financeListDetail}>{income.description || 'Income'} · {formatDateLabel(income.date)}</Text>
                    </View>
                    <Text style={[styles.historyAmount, { color: '#239D83' }]}>{formatINR(income.amount)}</Text>
                    <TouchableOpacity style={styles.historyIconButton} onPress={() => openEditIncome(income)}>
                      <Ionicons name="create-outline" size={18} color="#7054E8" />
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.historyIconButton} onPress={() => deleteIncome(income)}>
                      <Ionicons name="trash-outline" size={18} color="#D65B83" />
                    </TouchableOpacity>
                  </View>
                ))
              }

              <View style={styles.financeModalHeader}>
                <Text style={styles.dynamicFieldsTitle}>Bills</Text>
                <TouchableOpacity onPress={() => { setFinanceModalVisible(false); resetBillForm(); setBillModalVisible(true); }}><Text style={styles.financeLink}>+ Add</Text></TouchableOpacity>
              </View>
              {bills.length === 0 ? <Text style={styles.financeEmpty}>No bills are being tracked.</Text> :
                bills.slice(0, 20).map(bill => (
                  <View key={bill.id} style={styles.historyRow}>
                    <View style={styles.financeListText}>
                      <Text style={styles.financeListTitle}>{bill.title}</Text>
                      <Text style={styles.financeListDetail}>
                        {bill.provider ? `${bill.provider} · ` : ''}{bill.dueDate ? `Due ${formatDateLabel(bill.dueDate)}` : 'No due date'} · {bill.status === 'paid' ? 'Paid' : 'Pending'}
                      </Text>
                    </View>
                    <Text style={styles.historyAmount}>{formatINR(bill.amount)}</Text>
                    {bill.status === 'pending' && (
                      <TouchableOpacity style={styles.historyIconButton} onPress={() => openEditBill(bill)}>
                        <Ionicons name="create-outline" size={18} color="#7054E8" />
                      </TouchableOpacity>
                    )}
                    {bill.status === 'pending' ?
                      <TouchableOpacity style={styles.historyIconButton} onPress={() => markBillPaid(bill)}>
                        <Ionicons name="checkmark-circle-outline" size={20} color="#239D83" />
                      </TouchableOpacity> :
                      <Ionicons name="checkmark-circle" size={19} color="#239D83" />
                    }
                    <TouchableOpacity style={styles.historyIconButton} onPress={() => deleteBill(bill)}>
                      <Ionicons name="trash-outline" size={18} color="#D65B83" />
                    </TouchableOpacity>
                  </View>
                ))
              }

              <View style={styles.financeModalHeader}>
                <Text style={styles.dynamicFieldsTitle}>Reminders</Text>
                <TouchableOpacity onPress={() => { setFinanceModalVisible(false); setReminderTitle(''); setReminderDate(getLocalDateString()); setReminderTime('09:00'); setShowReminderTimePicker(false); setReminderNotes(''); setReminderModalVisible(true); }}><Text style={styles.financeLink}>+ Add</Text></TouchableOpacity>
              </View>
              {reminders.length === 0 ? <Text style={styles.financeEmpty}>No reminders created yet.</Text> :
                reminders.slice(0, 20).map(reminder => (
                  <View key={reminder.id} style={styles.historyRow}>
                    <TouchableOpacity style={styles.reminderCheck} onPress={() => toggleReminder(reminder)}>
                      <Ionicons name={reminder.completed ? 'checkmark-circle' : 'ellipse-outline'} size={20} color={reminder.completed ? '#239D83' : '#7054E8'} />
                    </TouchableOpacity>
                    <View style={styles.financeListText}>
                      <Text style={[styles.financeListTitle, reminder.completed && { textDecorationLine: 'line-through', color: '#A29DB4' }]}>{reminder.title}</Text>
                      <Text style={styles.financeListDetail}>{formatDateLabel(reminder.dueDate)}{reminder.repeatEvery && reminder.repeatUnit ? ` · Every ${reminder.repeatEvery} ${reminder.repeatUnit}${reminder.repeatEvery === 1 ? '' : 's'}` : ''}{reminder.completed ? ' · Completed' : ''}</Text>
                    </View>
                    <TouchableOpacity style={styles.historyIconButton} onPress={() => deleteReminder(reminder)}>
                      <Ionicons name="trash-outline" size={18} color="#D65B83" />
                    </TouchableOpacity>
                  </View>
                ))
              }
              <TouchableOpacity style={styles.modalCancel} onPress={() => setFinanceModalVisible(false)}>
                <Text style={styles.modalCancelText}>Close</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Monthly analysis and expense trends */}
      <Modal visible={monthlyReportVisible} transparent animationType="slide" onRequestClose={() => setMonthlyReportVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '93%' }]}>
            <ScrollView showsVerticalScrollIndicator={false}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <View style={{ flex: 1, paddingRight: 10 }}>
                  <Text style={styles.modalTitle}>Monthly analysis</Text>
                  <Text style={styles.modalSubtitle}>Your income, spending and savings for the selected month.</Text>
                </View>
                <TouchableOpacity onPress={() => setMonthlyReportVisible(false)} style={{ padding: 7 }}>
                  <Ionicons name="close-circle" size={27} color="#827C98" />
                </TouchableOpacity>
              </View>

              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#F7F5FC', borderRadius: 13, padding: 10, marginBottom: 15 }}>
                <TouchableOpacity
                  onPress={() => {
                    const next = new Date(reportMonthDate.getFullYear(), reportMonthDate.getMonth() - 1, 1);
                    setReportMonthKey(`${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`);
                  }}
                  style={{ padding: 8 }}
                >
                  <Ionicons name="chevron-back" size={22} color="#7054E8" />
                </TouchableOpacity>
                <Text style={{ color: '#292342', fontSize: 15, fontWeight: '800' }}>{reportMonthLabel}</Text>
                <TouchableOpacity
                  onPress={() => {
                    const next = new Date(reportMonthDate.getFullYear(), reportMonthDate.getMonth() + 1, 1);
                    const nextKey = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
                    if (nextKey <= getLocalDateString().slice(0, 7)) setReportMonthKey(nextKey);
                  }}
                  disabled={reportMonthKey >= getLocalDateString().slice(0, 7)}
                  style={{ padding: 8, opacity: reportMonthKey >= getLocalDateString().slice(0, 7) ? 0.3 : 1 }}
                >
                  <Ionicons name="chevron-forward" size={22} color="#7054E8" />
                </TouchableOpacity>
              </View>

              <View style={{ backgroundColor: '#FFFFFF', borderRadius: 16, borderWidth: 1, borderColor: '#EEEAF8', padding: 15, marginBottom: 15 }}>
                {[
                  { label: 'Total income', value: formatINR(reportIncomeTotal), color: '#239D83' },
                  { label: 'Total expenses', value: formatINR(reportExpenseTotal), color: '#292342' },
                  { label: 'Net savings', value: `${reportNetSavings < 0 ? '-' : ''}${formatINR(reportNetSavings)}`, color: reportNetSavings >= 0 ? '#239D83' : '#D65B83' },
                ].map(item => (
                  <View key={item.label} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: '#F2EFF8' }}>
                    <Text style={{ color: '#77718F', fontSize: 12 }}>{item.label}</Text>
                    <Text style={{ color: item.color, fontSize: 15, fontWeight: '800' }}>{item.value}</Text>
                  </View>
                ))}
                <Text style={{ color: '#827C98', fontSize: 10, marginTop: 9 }}>Savings = income recorded in this month minus expenses recorded in this month.</Text>
              </View>

              <View style={styles.financeModalHeader}>
                <Text style={styles.dynamicFieldsTitle}>Expense trend · last 6 months</Text>
              </View>
              <View style={{ backgroundColor: '#FFFFFF', borderRadius: 16, borderWidth: 1, borderColor: '#EEEAF8', padding: 14, marginBottom: 16 }}>
                {reportTrend.map(item => (
                  <View key={item.key} style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 11 }}>
                    <Text style={{ width: 38, color: '#77718F', fontSize: 11 }}>{item.label}</Text>
                    <View style={{ flex: 1, height: 13, backgroundColor: '#F1EEF8', borderRadius: 7, overflow: 'hidden', marginHorizontal: 8 }}>
                      <View style={{ height: '100%', width: `${item.total / reportTrendMaximum * 100}%`, backgroundColor: item.key === reportMonthKey ? '#7054E8' : '#A99BEA', borderRadius: 7 }} />
                    </View>
                    <Text style={{ width: 82, textAlign: 'right', color: '#292342', fontSize: 10, fontWeight: '700' }}>{formatINR(item.total)}</Text>
                  </View>
                ))}
                <Text style={{ color: '#9791AA', fontSize: 10 }}>Bars compare recorded expenses; months with no entries show ₹0.</Text>
              </View>

              <View style={styles.financeModalHeader}>
                <Text style={styles.dynamicFieldsTitle}>Category-wise spending</Text>
              </View>
              {reportCategoryTotals.length === 0 ? (
                <Text style={styles.financeEmpty}>No expenses were recorded in {reportMonthLabel}.</Text>
              ) : reportCategoryTotals.map(item => (
                <View key={item.category} style={{ marginBottom: 12 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 5 }}>
                    <Text style={styles.financeListTitle}>{item.category}</Text>
                    <Text style={styles.financeListDetail}>{formatINR(item.amount)} · {reportExpenseTotal > 0 ? Math.round(item.amount / reportExpenseTotal * 100) : 0}%</Text>
                  </View>
                  <View style={styles.budgetTrack}>
                    <View style={[styles.budgetFill, { width: `${reportExpenseTotal > 0 ? item.amount / reportExpenseTotal * 100 : 0}%` }]} />
                  </View>
                </View>
              ))}

              <View style={{ backgroundColor: '#F7F5FC', borderRadius: 13, padding: 13, marginTop: 5, marginBottom: 15 }}>
                <Text style={{ color: '#292342', fontSize: 12, fontWeight: '800' }}>Compared with previous month</Text>
                <Text style={{ color: reportExpenseChange > 0 ? '#D65B83' : '#239D83', fontSize: 13, fontWeight: '700', marginTop: 5 }}>
                  {reportExpenseChange > 0
                    ? `Expenses increased by ${formatINR(reportExpenseChange)}.`
                    : reportExpenseChange < 0
                      ? `Expenses decreased by ${formatINR(Math.abs(reportExpenseChange))}.`
                      : 'Expenses are unchanged compared with the previous month.'}
                </Text>
                <Text style={{ color: '#827C98', fontSize: 10, marginTop: 3 }}>Previous month expenses: {formatINR(previousReportExpenseTotal)}</Text>
              </View>

              <TouchableOpacity style={styles.modalCancel} onPress={() => setMonthlyReportVisible(false)}>
                <Text style={styles.modalCancelText}>Close report</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Upload or Scan selection modal */}
      <Modal visible={sourceModalVisible} transparent animationType="fade" onRequestClose={() => setSourceModalVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Add a document</Text>
            <Text style={styles.modalSubtitle}>Choose how you want to add your document.</Text>
            <TouchableOpacity style={styles.modalOption} onPress={pickDocument}>
              <View style={styles.modalOptionIcon}>
                <Ionicons name="cloud-upload-outline" size={23} color="#7054E8" />
              </View>
              <View style={styles.modalOptionText}>
                <Text style={styles.modalOptionTitle}>Upload a file</Text>
                <Text style={styles.modalOptionSub}>Choose a PDF or image from your phone</Text>
              </View>
              <Ionicons name="chevron-forward" size={19} color="#A29DB4" />
            </TouchableOpacity>
            <TouchableOpacity style={styles.modalOption} onPress={scanDocument}>
              <View style={[styles.modalOptionIcon, { backgroundColor: '#E5F7F1' }]}>
                <Ionicons name="scan-outline" size={23} color="#239D83" />
              </View>
              <View style={styles.modalOptionText}>
                <Text style={styles.modalOptionTitle}>Scan a document</Text>
                <Text style={styles.modalOptionSub}>Scan paper pages using your phone</Text>
              </View>
              <Ionicons name="chevron-forward" size={19} color="#A29DB4" />
            </TouchableOpacity>
            <TouchableOpacity style={styles.modalCancel} onPress={() => setSourceModalVisible(false)}>
              <Text style={styles.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* OCR text review modal */}
      <Modal
        visible={ocrModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!ocrLoading) {
            setOcrModalVisible(false);
            setPendingDocument(null);
            setExtractedText('');
          }
        }}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.nameModalIcon}>
              <Ionicons name="scan-outline" size={27} color="#7054E8" />
            </View>
            <Text style={styles.modalTitle}>Extracted document text</Text>
            <Text style={styles.modalSubtitle}>Review or correct the text detected from your document.</Text>
            {ocrLoading ? (
              <View style={styles.ocrLoading}>
                <ActivityIndicator size="large" color="#7054E8" />
                <Text style={styles.ocrLoadingText}>Reading your document...</Text>
              </View>
            ) : (
              <>
                <TextInput
                  style={styles.ocrTextInput}
                  value={extractedText}
                  onChangeText={setExtractedText}
                  placeholder="No text detected. You can still continue."
                  placeholderTextColor="#A29DB4"
                  multiline
                  textAlignVertical="top"
                />
                <TouchableOpacity style={styles.continueButton} onPress={continueFromOCR}>
                  <Text style={styles.continueButtonText}>Continue</Text>
                  <Ionicons name="arrow-forward" size={18} color="#FFFFFF" />
                </TouchableOpacity>
              </>
            )}
            {!ocrLoading && (
              <TouchableOpacity
                style={styles.modalCancel}
                onPress={() => {
                  setOcrModalVisible(false);
                  setPendingDocument(null);
                  setExtractedText('');
                }}
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      </Modal>

      {/* Gemini loading modal */}
      <Modal visible={aiLoading} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { alignItems: 'center' }]}>
            <ActivityIndicator size="large" color="#7054E8" />
            <Text style={[styles.modalTitle, { marginTop: 14 }]}>Analyzing document</Text>
            <Text style={styles.modalSubtitle}>Gemini is organizing the information for you.</Text>
          </View>
        </View>
      </Modal>

      {/* Gemini AI Review Modal */}
      <Modal visible={aiReviewVisible} transparent animationType="slide" onRequestClose={() => setAiReviewVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '88%' }]}>
            <View style={styles.nameModalIcon}>
              <Ionicons name="sparkles" size={27} color="#7054E8" />
            </View>
            <Text style={styles.modalTitle}>AI Document Analysis</Text>
            <Text style={styles.modalSubtitle}>Review and edit the information extracted by Gemini.</Text>

            {aiAnalysis && (
              <ScrollView style={{ width: '100%' }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                <View style={styles.classificationPanel}>
                  <Text style={styles.inputLabel}>DOCUMENT TYPE</Text>
                  <TextInput
                    style={styles.nameInput}
                    value={aiAnalysis.documentType}
                    onChangeText={value => updateAIField('documentType', value)}
                  />
                  <Text style={styles.inputLabel}>MAIN CATEGORY</Text>
                  <TextInput
                    style={styles.nameInput}
                    value={aiAnalysis.category}
                    onChangeText={value => updateAIField('category', value)}
                    placeholder="Main category"
                  />
                  <Text style={styles.inputLabel}>SUBCATEGORY</Text>
                  <TextInput
                    style={[styles.nameInput, { marginBottom: 0 }]}
                    value={aiAnalysis.subcategory ?? ''}
                    onChangeText={value => updateAIField('subcategory', value)}
                    placeholder="Subcategory"
                  />
                  <Text style={styles.classificationHint}>
                    Existing folders will be reused. New names will be added only after your confirmation.
                  </Text>
                </View>

                <Text style={styles.inputLabel}>CLASSIFICATION CONFIDENCE</Text>
                <Text style={styles.confidenceText}>
                  {Math.round((aiAnalysis.classificationConfidence ?? 0) * 100)}%
                </Text>
                {!!aiAnalysis.classificationReason && (
                  <Text style={styles.classificationReason}>{aiAnalysis.classificationReason}</Text>
                )}

                <Text style={styles.inputLabel}>PROVIDER / COMPANY</Text>
                <TextInput style={styles.nameInput} value={aiAnalysis.provider ?? ''} onChangeText={value => updateAIField('provider', value)} placeholder="Provider name" />

                <Text style={styles.inputLabel}>CUSTOMER / ACCOUNT HOLDER</Text>
                <TextInput style={styles.nameInput} value={aiAnalysis.personName ?? ''} onChangeText={value => updateAIField('personName', value)} placeholder="Person name" />

                <Text style={styles.inputLabel}>DOCUMENT TITLE</Text>
                <TextInput style={styles.nameInput} value={aiAnalysis.title ?? ''} onChangeText={value => updateAIField('title', value)} placeholder="Document title" />

                <Text style={styles.inputLabel}>AMOUNT</Text>
                <TextInput style={styles.nameInput} value={aiAnalysis.amount?.toString() ?? ''} onChangeText={value => updateAIField('amount', value)} keyboardType="decimal-pad" placeholder="Amount" />

                <Text style={styles.inputLabel}>CURRENCY</Text>
                <TextInput style={styles.nameInput} value={aiAnalysis.currency ?? ''} onChangeText={value => updateAIField('currency', value)} placeholder="Currency" />

                <Text style={styles.inputLabel}>BILL / DOCUMENT DATE</Text>
                <TextInput style={styles.nameInput} value={aiAnalysis.billDate ?? ''} onChangeText={value => updateAIField('billDate', value)} placeholder="Document date" />

                <Text style={styles.inputLabel}>DUE DATE</Text>
                <TextInput style={styles.nameInput} value={aiAnalysis.dueDate ?? ''} onChangeText={value => updateAIField('dueDate', value)} placeholder="Due date" />

                <Text style={styles.inputLabel}>EXPIRY DATE</Text>
                <TextInput style={styles.nameInput} value={aiAnalysis.expiryDate ?? ''} onChangeText={value => updateAIField('expiryDate', value)} placeholder="Expiry date" />

                <Text style={styles.inputLabel}>INVOICE / POLICY NUMBER</Text>
                <TextInput style={styles.nameInput} value={aiAnalysis.invoiceNumber ?? ''} onChangeText={value => updateAIField('invoiceNumber', value)} placeholder="Invoice or policy number" />

                <Text style={styles.inputLabel}>PAYMENT MODE</Text>
                <TextInput style={styles.nameInput} value={aiAnalysis.paymentMode ?? ''} onChangeText={value => updateAIField('paymentMode', value)} placeholder="Payment mode" />

                <Text style={styles.inputLabel}>NOTES</Text>
                <TextInput style={[styles.nameInput, { minHeight: 75 }]} value={aiAnalysis.notes} onChangeText={value => updateAIField('notes', value)} multiline />

                {aiAnalysis.customFields.length > 0 && (
                  <View style={styles.dynamicFieldsSection}>
                    <Text style={styles.dynamicFieldsTitle}>Document-Specific Information</Text>
                    {aiAnalysis.customFields.map((field, index) => (
                      <View key={`${field.key}-${index}`}>
                        <Text style={styles.inputLabel}>{field.label.toUpperCase()}</Text>
                        <TextInput
                          style={styles.nameInput}
                          value={field.value ?? ''}
                          onChangeText={value => updateAICustomField(index, value)}
                          placeholder={`Enter ${field.label}`}
                          keyboardType={field.type === 'number' || field.type === 'currency' ? 'decimal-pad' : 'default'}
                        />
                      </View>
                    ))}
                  </View>
                )}

                {aiAnalysis.lineItems.length > 0 && (
                  <View style={styles.dynamicFieldsSection}>
                    <Text style={styles.dynamicFieldsTitle}>Line Items</Text>
                    {aiAnalysis.lineItems.map((item, index) => (
                      <View key={`line-${index}`} style={styles.lineItemCard}>
                        <Text style={styles.inputLabel}>ITEM {index + 1}</Text>
                        <TextInput style={styles.nameInput} value={item.name} onChangeText={value => updateAILineItem(index, 'name', value)} placeholder="Item name" />
                        <TextInput style={styles.nameInput} value={item.amount?.toString() ?? ''} onChangeText={value => updateAILineItem(index, 'amount', value)} keyboardType="decimal-pad" placeholder="Item amount" />
                        <TextInput style={styles.nameInput} value={item.date ?? ''} onChangeText={value => updateAILineItem(index, 'date', value)} placeholder="Item date" />
                      </View>
                    ))}
                  </View>
                )}

                <TouchableOpacity style={styles.continueButton} onPress={confirmAIReview}>
                  <Text style={styles.continueButtonText}>Confirm Details</Text>
                  <Ionicons name="arrow-forward" size={18} color="#FFFFFF" />
                </TouchableOpacity>
                <TouchableOpacity style={styles.modalCancel} onPress={skipAIReview}>
                  <Text style={styles.modalCancelText}>Skip Review</Text>
                </TouchableOpacity>
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>

      {/* Document naming modal */}
      <Modal visible={nameModalVisible} transparent animationType="fade" onRequestClose={cancelDocumentNaming}>
        <KeyboardAvoidingView style={styles.modalBackdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.modalCard}>
            <View style={styles.nameModalIcon}>
              <Ionicons name="document-text-outline" size={27} color="#7054E8" />
            </View>
            <Text style={styles.modalTitle}>Name your document</Text>
            <Text style={styles.modalSubtitle}>Enter a name that will help you find this document later.</Text>
            <Text style={styles.inputLabel}>DOCUMENT NAME</Text>
            <TextInput
              style={styles.nameInput}
              value={documentName}
              onChangeText={setDocumentName}
              placeholder="e.g. Aadhaar Card"
              placeholderTextColor="#A29DB4"
              autoFocus
              selectTextOnFocus
            />
            <TouchableOpacity style={styles.continueButton} onPress={continueToCategory}>
              <Text style={styles.continueButtonText}>Continue</Text>
              <Ionicons name="arrow-forward" size={18} color="#FFFFFF" />
            </TouchableOpacity>
            <TouchableOpacity style={styles.modalCancel} onPress={cancelDocumentNaming}>
              <Text style={styles.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Final category and subcategory confirmation modal */}
      <Modal visible={categoryModalVisible} transparent animationType="fade" onRequestClose={cancelCategorySelection}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '88%' }]}>
            <Text style={styles.modalTitle}>Confirm document folder</Text>
            <Text style={styles.modalSubtitle}>Confirm the suggested location or choose your own category and subcategory.</Text>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <Text style={styles.inputLabel}>MAIN CATEGORY</Text>
              <TextInput
                style={styles.nameInput}
                value={finalCategoryName}
                onChangeText={value => {
                  setFinalCategoryName(value);
                  if (!getCategoryByName(value)) setFinalSubcategoryName('');
                }}
                placeholder="Enter or select a main category"
              />
              <View style={styles.chipWrap}>
                {categoryTree.map(category => (
                  <Pressable
                    key={category.id}
                    style={[styles.choiceChip, finalCategoryName.toLowerCase() === category.name.toLowerCase() && styles.choiceChipSelected]}
                    onPress={() => {
                      setFinalCategoryName(category.name);
                      const existingSubcategory = category.subcategories.find(
                        item => item.name.toLowerCase() === finalSubcategoryName.toLowerCase()
                      );
                      if (!existingSubcategory) setFinalSubcategoryName('');
                    }}
                  >
                    <Text style={[styles.choiceChipText, finalCategoryName.toLowerCase() === category.name.toLowerCase() && styles.choiceChipTextSelected]}>{category.name}</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.helperText}>A new main category typed here will be created after you confirm saving.</Text>

              <Text style={[styles.inputLabel, { marginTop: 15 }]}>SUBCATEGORY (OPTIONAL)</Text>
              <TextInput
                style={styles.nameInput}
                value={finalSubcategoryName}
                onChangeText={setFinalSubcategoryName}
                placeholder="Enter or select a subcategory"
              />
              {finalSubcategoryOptions.length > 0 && (
                <View style={styles.chipWrap}>
                  {finalSubcategoryOptions.map(subcategory => (
                    <Pressable
                      key={subcategory.id}
                      style={[styles.choiceChip, finalSubcategoryName.toLowerCase() === subcategory.name.toLowerCase() && styles.choiceChipSelected]}
                      onPress={() => setFinalSubcategoryName(subcategory.name)}
                    >
                      <Text style={[styles.choiceChipText, finalSubcategoryName.toLowerCase() === subcategory.name.toLowerCase() && styles.choiceChipTextSelected]}>{subcategory.name}</Text>
                    </Pressable>
                  ))}
                </View>
              )}
              <Text style={styles.helperText}>If this subcategory does not exist yet, LifeNest will create it after confirmation. Leave it blank to save directly in the main category.</Text>

              <TouchableOpacity style={styles.continueButton} onPress={savePendingDocument}>
                <Text style={styles.continueButtonText}>Confirm & Save Document</Text>
                <Ionicons name="checkmark" size={19} color="#FFFFFF" />
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalCancel} onPress={cancelCategorySelection}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Add custom main category modal */}
      <Modal visible={categoryEditorVisible} transparent animationType="fade" onRequestClose={() => setCategoryEditorVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.nameModalIcon}>
              <Ionicons name="folder-open-outline" size={26} color="#7054E8" />
            </View>
            <Text style={styles.modalTitle}>Create a category</Text>
            <Text style={styles.modalSubtitle}>Create your own main folder, such as My Important Documents.</Text>
            <Text style={styles.inputLabel}>CATEGORY NAME</Text>
            <TextInput style={styles.nameInput} value={newCategoryName} onChangeText={setNewCategoryName} placeholder="e.g. My Important Documents" />
            <TouchableOpacity style={styles.continueButton} onPress={createCustomCategory}>
              <Text style={styles.continueButtonText}>Create Category</Text>
              <Ionicons name="checkmark" size={18} color="#FFFFFF" />
            </TouchableOpacity>
            <TouchableOpacity style={styles.modalCancel} onPress={() => setCategoryEditorVisible(false)}>
              <Text style={styles.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Add custom subcategory modal */}
      <Modal visible={subcategoryEditorVisible} transparent animationType="fade" onRequestClose={() => setSubcategoryEditorVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.nameModalIcon}>
              <Ionicons name="folder-outline" size={26} color="#7054E8" />
            </View>
            <Text style={styles.modalTitle}>Create a subcategory</Text>
            <Text style={styles.modalSubtitle}>
              Add a folder inside {categoryTree.find(item => item.id === subcategoryParentId)?.name || 'this category'}.
            </Text>
            <Text style={styles.inputLabel}>SUBCATEGORY NAME</Text>
            <TextInput style={styles.nameInput} value={newSubcategoryName} onChangeText={setNewSubcategoryName} placeholder="e.g. Family Documents" />
            <TouchableOpacity style={styles.continueButton} onPress={createCustomSubcategory}>
              <Text style={styles.continueButtonText}>Create Subcategory</Text>
              <Ionicons name="checkmark" size={18} color="#FFFFFF" />
            </TouchableOpacity>
            <TouchableOpacity style={styles.modalCancel} onPress={() => setSubcategoryEditorVisible(false)}>
              <Text style={styles.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F7F6FC' },
  topSection: {
    backgroundColor: '#5B42D6',
    paddingTop: 22,
    paddingHorizontal: 22,
    paddingBottom: 34,
    borderBottomLeftRadius: 30,
    borderBottomRightRadius: 30,
  },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  brand: { fontSize: 27, fontWeight: '900', color: '#FFFFFF', letterSpacing: 0.5 },
  greeting: { color: '#D9D1FF', fontSize: 9, fontWeight: '800', letterSpacing: 2, marginTop: 4 },
  profileButton: { width: 44, height: 44, borderRadius: 15, backgroundColor: '#765FE1', justifyContent: 'center', alignItems: 'center' },
  welcome: { fontSize: 25, fontWeight: '800', color: '#FFFFFF', marginTop: 28 },
  welcomeSub: { color: '#E0DAFF', fontSize: 12, marginTop: 8, lineHeight: 19 },
  heroCard: { backgroundColor: '#FFFFFF', marginTop: 25, borderRadius: 21, padding: 18 },
  heroTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  heroLabel: { color: '#8B84A5', fontSize: 9, fontWeight: '800', letterSpacing: 1.2 },
  heroTitle: { color: '#292342', fontSize: 17, fontWeight: '800', marginTop: 7 },
  heroIcon: { width: 43, height: 43, borderRadius: 14, backgroundColor: '#7054E8', justifyContent: 'center', alignItems: 'center' },
  heroDivider: { height: 1, backgroundColor: '#EFEDF5', marginVertical: 17 },
  heroBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  heroNumber: { color: '#5B42D6', fontSize: 25, fontWeight: '900' },
  heroCaption: { color: '#8B84A5', fontSize: 11, marginTop: 3 },
  heroButton: { backgroundColor: '#5B42D6', paddingVertical: 12, paddingHorizontal: 18, borderRadius: 12 },
  heroButtonText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  content: { paddingHorizontal: 19, paddingTop: 23 },
  searchBox: { height: 53, backgroundColor: '#FFFFFF', borderRadius: 16, paddingHorizontal: 15, flexDirection: 'row', alignItems: 'center', elevation: 2 },
  searchInput: { flex: 1, marginLeft: 10, color: '#292342', fontSize: 13 },
  sectionHeader: { marginTop: 28, marginBottom: 14 },
  sectionTitle: { color: '#292342', fontSize: 18, fontWeight: '900' },
  sectionSub: { color: '#9791AA', fontSize: 11, marginTop: 5 },
  statsRow: { flexDirection: 'row', gap: 9 },
  statCard: { flex: 1, backgroundColor: '#FFFFFF', borderRadius: 17, padding: 11, minHeight: 125, justifyContent: 'center' },
  statIcon: { height: 38, width: 38, borderRadius: 12, justifyContent: 'center', alignItems: 'center', marginBottom: 10 },
  statNumber: { fontSize: 17, fontWeight: '900', color: '#292342' },
  statLabel: { fontSize: 9, color: '#9791AA', marginTop: 4 },
  categoryGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 11 },
  categoryCardContainer: { width: '48%', position: 'relative' },
  categoryDeleteButton: { position: 'absolute', top: 8, right: 8, width: 30, height: 30, borderRadius: 10, backgroundColor: '#FFF1F3', alignItems: 'center', justifyContent: 'center', zIndex: 2 },
  categoryCard: { width: '48%', backgroundColor: '#FFFFFF', borderRadius: 18, padding: 14, minHeight: 145, borderWidth: 1, borderColor: '#FFFFFF' },
  categoryIcon: { width: 43, height: 43, borderRadius: 13, justifyContent: 'center', alignItems: 'center', marginBottom: 12 },
  categoryName: { color: '#292342', fontSize: 13, fontWeight: '900' },
  categoryCount: { color: '#9791AA', fontSize: 10, marginTop: 5 },
  categoryArrow: { position: 'absolute', right: 13, bottom: 13 },
  addCategoryCard: { width: '48%', backgroundColor: '#FFFFFF', borderRadius: 18, padding: 14, minHeight: 145, borderWidth: 1, borderColor: '#DCD4FA', borderStyle: 'dashed' },
  addCategoryIcon: { width: 43, height: 43, borderRadius: 13, justifyContent: 'center', alignItems: 'center', marginBottom: 12, backgroundColor: '#F0ECFF' },
  selectedCategoryScreen: { marginTop: 25, marginBottom: 10 },
  backButton: { flexDirection: 'row', alignItems: 'center', marginBottom: 23, gap: 8 },
  backButtonText: { color: '#7054E8', fontSize: 13, fontWeight: '800' },
  categoryScreenHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 },
  selectedCategoryTitle: { color: '#292342', fontSize: 25, fontWeight: '900' },
  selectedCategoryIcon: { width: 55, height: 55, borderRadius: 17, backgroundColor: '#F0ECFF', justifyContent: 'center', alignItems: 'center' },
  categoryAddButton: { backgroundColor: '#5B42D6', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 14, borderRadius: 13, marginBottom: 22, gap: 7 },
  categoryAddButtonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  categoryDocumentsHeader: { marginTop: 8, marginBottom: 15 },
  actionsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 11 },
  actionCard: { width: '48%', flexGrow: 1, backgroundColor: '#FFFFFF', borderRadius: 18, padding: 15, minHeight: 135 },
  actionIcon: { width: 43, height: 43, borderRadius: 14, justifyContent: 'center', alignItems: 'center', marginBottom: 12 },
  actionTitle: { color: '#292342', fontSize: 13, fontWeight: '800' },
  actionSub: { color: '#9791AA', fontSize: 10, marginTop: 5 },
  documentsHeader: { marginTop: 29, marginBottom: 15, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  documentCard: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 13, marginBottom: 10, flexDirection: 'row', alignItems: 'center' },
  documentOpen: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  fileIcon: { width: 45, height: 45, borderRadius: 13, backgroundColor: '#F0ECFF', justifyContent: 'center', alignItems: 'center' },
  documentInfo: { flex: 1, marginLeft: 12, marginRight: 8 },
  documentTitle: { color: '#292342', fontWeight: '800', fontSize: 12 },
  documentDetail: { color: '#9791AA', fontSize: 10, marginTop: 5 },
  deleteButton: { padding: 8 },
  emptyCard: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 25, alignItems: 'center' },
  emptyText: { color: '#9791AA', fontSize: 12, marginTop: 9, textAlign: 'center' },
  emptySubText: { color: '#9791AA', fontSize: 11, textAlign: 'center', lineHeight: 18, marginTop: 8 },
  footer: { textAlign: 'center', color: '#AAA4B9', fontSize: 10, marginTop: 25, marginBottom: 30 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(24, 18, 48, 0.48)', justifyContent: 'center', padding: 22 },
  modalCard: { backgroundColor: '#FFFFFF', borderRadius: 22, padding: 20 },
  modalTitle: { color: '#292342', fontSize: 19, fontWeight: '900' },
  modalSubtitle: { color: '#9791AA', fontSize: 12, lineHeight: 18, marginTop: 6, marginBottom: 15 },
  modalOption: { flexDirection: 'row', alignItems: 'center', paddingVertical: 13, borderTopWidth: 1, borderTopColor: '#F0EDF7' },
  modalOptionIcon: { width: 43, height: 43, borderRadius: 13, backgroundColor: '#F0ECFF', justifyContent: 'center', alignItems: 'center' },
  modalOptionText: { flex: 1, marginLeft: 12, marginRight: 8 },
  modalOptionTitle: { color: '#292342', fontSize: 13, fontWeight: '800' },
  modalOptionSub: { color: '#9791AA', fontSize: 10, marginTop: 4 },
  nameModalIcon: { width: 49, height: 49, borderRadius: 15, backgroundColor: '#F0ECFF', justifyContent: 'center', alignItems: 'center', marginBottom: 15 },
  inputLabel: { color: '#8B84A5', fontSize: 10, fontWeight: '800', letterSpacing: 1, marginBottom: 8 },
  nameInput: { minHeight: 49, borderWidth: 1, borderColor: '#E6E1F2', borderRadius: 12, paddingHorizontal: 13, paddingVertical: 12, color: '#292342', fontSize: 13, marginBottom: 15 },
  continueButton: { backgroundColor: '#5B42D6', paddingVertical: 14, borderRadius: 12, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 9, marginTop: 4 },
  continueButtonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  modalCancel: { marginTop: 12, alignItems: 'center', paddingVertical: 12, backgroundColor: '#F3F1FA', borderRadius: 12 },
  modalCancelText: { color: '#7054E8', fontWeight: '800', fontSize: 12 },
  ocrTextInput: { minHeight: 180, maxHeight: 280, borderWidth: 1, borderColor: '#E6E1F2', borderRadius: 12, padding: 13, color: '#292342', fontSize: 12, lineHeight: 19, marginBottom: 15 },
  ocrLoading: { paddingVertical: 35, alignItems: 'center' },
  ocrLoadingText: { color: '#9791AA', fontSize: 12, marginTop: 12 },
  classificationPanel: { backgroundColor: '#F0ECFF', padding: 13, borderRadius: 12, marginBottom: 16 },
  classificationHint: { color: '#77718F', fontSize: 10, lineHeight: 15, marginTop: 10 },
  confidenceText: { color: '#7054E8', fontSize: 13, fontWeight: '800', marginBottom: 8 },
  classificationReason: { color: '#9791AA', fontSize: 12, lineHeight: 18, marginBottom: 16 },
  dynamicFieldsSection: { marginTop: 12, marginBottom: 18 },
  dynamicFieldsTitle: { color: '#292342', fontSize: 15, fontWeight: '900', marginBottom: 14 },
  lineItemCard: { backgroundColor: '#FAF9FD', borderWidth: 1, borderColor: '#EFEDF5', borderRadius: 12, padding: 12, marginBottom: 12 },
  helperText: { color: '#9791AA', fontSize: 10, lineHeight: 15, marginTop: -7, marginBottom: 10 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  choiceChip: { backgroundColor: '#F3F1FA', borderRadius: 20, paddingVertical: 8, paddingHorizontal: 12, borderWidth: 1, borderColor: '#E6E1F2' },
  choiceChipSelected: { backgroundColor: '#7054E8', borderColor: '#7054E8' },
  choiceChipText: { color: '#7054E8', fontSize: 11, fontWeight: '700' },
  choiceChipTextSelected: { color: '#FFFFFF' },
  financePanel: { backgroundColor: '#FFFFFF', borderRadius: 19, padding: 16, marginBottom: 8, borderWidth: 1, borderColor: '#F0EDF7' },
  financeTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  financeEyebrow: { color: '#8B84A5', fontSize: 9, fontWeight: '800', letterSpacing: 1.1 },
  financeMainAmount: { color: '#292342', fontSize: 25, fontWeight: '900', marginTop: 5 },
  financeDetailsButton: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#F0ECFF', paddingVertical: 8, paddingHorizontal: 11, borderRadius: 10, gap: 2 },
  financeDetailsButtonText: { color: '#7054E8', fontSize: 11, fontWeight: '800' },
  budgetTrack: { height: 8, borderRadius: 10, backgroundColor: '#F0EDF7', overflow: 'hidden', marginTop: 11 },
  budgetFill: { height: '100%', borderRadius: 10, backgroundColor: '#7054E8' },
  budgetCaptionRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 7 },
  budgetCaption: { color: '#9791AA', fontSize: 10, fontWeight: '700' },
  financeMetricRow: { flexDirection: 'row', marginTop: 17, paddingTop: 14, borderTopWidth: 1, borderTopColor: '#F0EDF7' },
  financeMetric: { flex: 1 },
  financeMetricLabel: { color: '#9791AA', fontSize: 10, marginBottom: 5 },
  financeMetricValue: { color: '#292342', fontSize: 13, fontWeight: '900' },
  financeQuickRow: { flexDirection: 'row', gap: 9, marginTop: 14 },
  financeQuickButton: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#F7F5FD', paddingVertical: 9, paddingHorizontal: 11, borderRadius: 10 },
  financeQuickText: { color: '#7054E8', fontSize: 10, fontWeight: '800' },
  financeDivider: { height: 1, backgroundColor: '#F0EDF7', marginVertical: 15 },
  financeSubheading: { color: '#292342', fontSize: 13, fontWeight: '900' },
  financeLink: { color: '#7054E8', fontSize: 11, fontWeight: '800' },
  financeEmpty: { color: '#9791AA', fontSize: 11, lineHeight: 17, marginTop: 10, marginBottom: 4 },
  financeListRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: '#F5F3F8' },
  financeListIcon: { width: 34, height: 34, borderRadius: 11, alignItems: 'center', justifyContent: 'center', marginRight: 10 },
  financeListText: { flex: 1, minWidth: 0 },
  financeListTitle: { color: '#292342', fontSize: 11, fontWeight: '800' },
  financeListDetail: { color: '#9791AA', fontSize: 9, marginTop: 4 },
  financeDoneButton: { width: 32, height: 32, borderRadius: 10, backgroundColor: '#E5F7F1', alignItems: 'center', justifyContent: 'center', marginLeft: 8 },
  financeAnalyticsCard: { backgroundColor: '#F8F7FC', borderRadius: 14, padding: 14, marginBottom: 19 },
  financeAnalyticsRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 7 },
  financeAnalyticsValue: { color: '#292342', fontSize: 13, fontWeight: '900' },
  financeSetBudgetButton: { backgroundColor: '#F0ECFF', borderRadius: 10, paddingVertical: 10, alignItems: 'center', marginTop: 8 },
  financeSetBudgetText: { color: '#7054E8', fontSize: 11, fontWeight: '800' },
  categorySpendRow: { marginBottom: 13 },
  categorySpendHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  financeModalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 20, marginBottom: 7 },
  historyRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#F0EDF7', gap: 6 },
  historyAmount: { color: '#292342', fontSize: 11, fontWeight: '900' },
  historyIconButton: { padding: 5 },
  reminderCheck: { padding: 4, marginRight: 2 },
});
