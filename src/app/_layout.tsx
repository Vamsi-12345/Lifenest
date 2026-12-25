import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { onAuthStateChanged } from 'firebase/auth';
import { useEffect, useState } from 'react';
import { Alert, AppState, useColorScheme } from 'react-native';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import AppTabs from '@/components/app-tabs';
import { auth } from '@/lib/firebase';
import {
  downloadCloudDataToLocal,
  migrateLocalDataToFirestore,
  flushPendingCloudChanges,
} from '@/lib/firestore-sync';
import LoginScreen from './login';

SplashScreen.preventAutoHideAsync();

export default function TabLayout() {
  const colorScheme = useColorScheme();

  const [user, setUser] = useState<any>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [loadingCloudData, setLoadingCloudData] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setLoadingCloudData(Boolean(currentUser));
      setCheckingAuth(false);
      SplashScreen.hideAsync();
    });

    return unsubscribe;
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener(
      'change',
      async (nextAppState) => {
        if (nextAppState === 'active') {
          const userId = auth.currentUser?.uid;

          if (!userId) return;

          try {
            const result = await flushPendingCloudChanges(userId);
            console.log('Foreground cloud sync retry:', result);
          } catch (error) {
            console.error('Foreground cloud sync failed:', error);
          }
        }
      },
    );

    return () => {
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (!user?.uid) {
      return;
    }

    let active = true;

    const syncData = async () => {
      try {
        const result = await migrateLocalDataToFirestore(user.uid);

        if (!active) return;

        if (result.alreadyMigrated) {
          console.log('LifeNest data was already migrated.');
        } else {
          console.log(
            `LifeNest migration completed. Uploaded ${result.uploaded} records.`,
          );
        }

        const retryResult = await flushPendingCloudChanges(user.uid);
        console.log('LifeNest pending sync retry:', retryResult);

        await downloadCloudDataToLocal(user.uid);

        if (!active) return;

        console.log('LifeNest cloud data downloaded successfully.');
      } catch (error) {
        console.error('LifeNest cloud sync failed:', error);

        if (active) {
          Alert.alert(
            'Cloud sync incomplete',
            'Your locally saved data is still available. Please check your internet connection. Cloud data may not be up to date.',
          );
        }
      } finally {
        if (active) {
          setLoadingCloudData(false);
        }
      }
    };

    syncData();

    return () => {
      active = false;
    };
  }, [user?.uid]);

  return (
    <ThemeProvider
      value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}
    >
      <AnimatedSplashOverlay />

      {checkingAuth ? null : user ? (
        loadingCloudData ? null : (
          <AppTabs />
        )
      ) : (
        <LoginScreen />
      )}
    </ThemeProvider>
  );
}