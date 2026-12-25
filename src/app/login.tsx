
import { useState } from 'react';
import {
    ActivityIndicator,
    Alert,
    KeyboardAvoidingView,
    Platform,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    TouchableOpacity,
    View,
} from 'react-native';

import {
    createUserWithEmailAndPassword,
    sendPasswordResetEmail,
    signInWithEmailAndPassword,
} from 'firebase/auth';

import { auth } from '@/lib/firebase';

export default function LoginScreen() {
  const [isSignup, setIsSignup] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);

  const handleAuth = async () => {
    if (!email.trim() || !password) {
      Alert.alert('Missing details', 'Please enter your email and password.');
      return;
    }

    if (password.length < 6) {
      Alert.alert('Invalid password', 'Password must contain at least 6 characters.');
      return;
    }

    try {
      setLoading(true);

      if (isSignup) {
        await createUserWithEmailAndPassword(
          auth,
          email.trim(),
          password
        );

        Alert.alert('Success', 'Your LifeNest account has been created.');
      } else {
        await signInWithEmailAndPassword(
          auth,
          email.trim(),
          password
        );

        Alert.alert('Welcome back', 'Login successful!');
      }
    } catch (error: any) {
      Alert.alert(
        'Authentication failed',
        error.message || 'Something went wrong.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async () => {
    if (!email.trim()) {
      Alert.alert('Email required', 'Enter your email address first.');
      return;
    }

    try {
      setLoading(true);
      await sendPasswordResetEmail(auth, email.trim());
      Alert.alert('Email sent', 'Check your inbox for the password reset link.');
    } catch (error: any) {
      Alert.alert('Error', error.message || 'Could not send reset email.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.container}>
          <Text style={styles.logo}>LifeNest</Text>

          <Text style={styles.heading}>
            {isSignup ? 'Create Account' : 'Welcome Back'}
          </Text>

          <Text style={styles.subtitle}>
            {isSignup
              ? 'Create your account to manage your finances.'
              : 'Sign in to continue managing your finances.'}
          </Text>

          <Text style={styles.label}>Email Address</Text>
          <TextInput
            style={styles.input}
            placeholder="Enter your email"
            placeholderTextColor="#888"
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
          />

          <Text style={styles.label}>Password</Text>
          <TextInput
            style={styles.input}
            placeholder="Enter your password"
            placeholderTextColor="#888"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCapitalize="none"
          />

          {!isSignup && (
            <TouchableOpacity
              onPress={handleForgotPassword}
              disabled={loading}
              style={styles.forgotButton}
            >
              <Text style={styles.forgotText}>Forgot Password?</Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            style={[styles.mainButton, loading && styles.disabledButton]}
            onPress={handleAuth}
            disabled={loading}
          >
            {loading ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <Text style={styles.mainButtonText}>
                {isSignup ? 'Create Account' : 'Login'}
              </Text>
            )}
          </TouchableOpacity>

          <View style={styles.switchContainer}>
            <Text style={styles.switchText}>
              {isSignup
                ? 'Already have an account? '
                : "Don't have an account? "}
            </Text>

            <TouchableOpacity
              onPress={() => setIsSignup(!isSignup)}
              disabled={loading}
            >
              <Text style={styles.switchLink}>
                {isSignup ? 'Login' : 'Sign Up'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F5F7FA',
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 24,
  },
  container: {
    width: '100%',
    maxWidth: 450,
    alignSelf: 'center',
    backgroundColor: '#FFFFFF',
    padding: 28,
    borderRadius: 20,
    elevation: 4,
  },
  logo: {
    fontSize: 34,
    fontWeight: 'bold',
    color: '#247B67',
    textAlign: 'center',
    marginBottom: 30,
  },
  heading: {
    fontSize: 26,
    fontWeight: 'bold',
    color: '#172B4D',
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 14,
    color: '#718096',
    marginBottom: 28,
    lineHeight: 21,
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
    color: '#263238',
    marginBottom: 8,
  },
  input: {
    height: 52,
    borderWidth: 1,
    borderColor: '#DCE3E8',
    borderRadius: 10,
    paddingHorizontal: 14,
    fontSize: 15,
    color: '#172B4D',
    marginBottom: 20,
    backgroundColor: '#FFFFFF',
  },
  forgotButton: {
    alignSelf: 'flex-end',
    marginBottom: 22,
  },
  forgotText: {
    color: '#247B67',
    fontWeight: '600',
    fontSize: 13,
  },
  mainButton: {
    height: 52,
    backgroundColor: '#247B67',
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  disabledButton: {
    opacity: 0.7,
  },
  mainButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: 'bold',
  },
  switchContainer: {
    flexDirection: 'row',
    justifyContent: 'center',
    marginTop: 25,
    flexWrap: 'wrap',
  },
  switchText: {
    color: '#718096',
    fontSize: 14,
  },
  switchLink: {
    color: '#247B67',
    fontSize: 14,
    fontWeight: 'bold',
  },
});
