import admin from '../config/firebase.js';
import userRepository from '../repositories/userRepository.js';

const authController = {
  async signup(req, res) {
    try {
      const { idToken, username } = req.body;

      if (!idToken || !username) {
        return res.status(400).json({ error: 'ID token and username are required' });
      }

      const decodedToken = await admin.auth().verifyIdToken(idToken);

      const user = await userRepository.createUser({
        uid: decodedToken.uid,
        username,
        email: decodedToken.email,
      });

      res.status(201).json({ message: 'User created successfully', user });
    } catch (error) {
      console.error('Signup error:', error);
      if (error.code === '23505' || error.code === 'ER_DUP_ENTRY') {
        return res.status(400).json({ error: 'Username already exists' });
      }
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  async getMe(req, res) {
    try {
      const token = req.headers.authorization?.split(' ')[1];

      if (!token) {
        return res.status(401).json({ error: 'Not authenticated' });
      }

      const decodedToken = await admin.auth().verifyIdToken(token);
      const user = await userRepository.findByUid(decodedToken.uid);

      return res.json(user || {
        firebaseUid: decodedToken.uid,
        email: decodedToken.email,
        username: decodedToken.email?.split('@')[0] || 'user',
      });
    } catch (error) {
      console.error('ME endpoint error:', error);
      res.status(401).json({ error: 'Authentication failed' });
    }
  },

  // Syncs Firebase user into the Supabase DB on every sign-in (email/password + Google OAuth).
  async handleToken(req, res) {
    try {
      const { idToken } = req.body;

      if (!idToken) {
        return res.status(400).json({ error: 'No ID token provided' });
      }

      const decodedToken = await admin.auth().verifyIdToken(idToken);

      const fullName = decodedToken.name || '';
      const baseUsername =
        fullName.replace(/\s+/g, '_').toLowerCase() ||
        decodedToken.email?.split('@')[0] ||
        'user';
      const username = `${baseUsername}_${decodedToken.uid.substring(0, 6)}`;

      const user = await userRepository.upsertUser({
        uid: decodedToken.uid,
        username,
        email: decodedToken.email,
      });

      res.json({ success: true, user });
    } catch (error) {
      console.error('Token handling error:', error);
      if (error.code === '23505' || error.code === 'ER_DUP_ENTRY') {
        return res.status(400).json({ error: 'Username already exists, please choose another' });
      }
      res.status(500).json({ error: 'Internal server error' });
    }
  },
};

export default authController;
