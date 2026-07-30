const express = require('express');
const cors = require('cors');
const path = require('path');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;
const MONGO_URI = process.env.MONGO_URI;
const JWT_SECRET = process.env.JWT_SECRET || 'afritech_secret_key_default';

// ==========================================
// 1. CONNEXION À MONGO DB
// ==========================================
if (!MONGO_URI) {
  console.error('❌ Erreur : MONGO_URI manquant dans le fichier .env');
  process.exit(1);
}

mongoose.connect(MONGO_URI)
  .then(() => console.log('🍃 Connecté avec succès à MongoDB Atlas !'))
  .catch((err) => {
    console.error('❌ Erreur de connexion MongoDB :', err.message);
    process.exit(1);
  });

// ==========================================
// 2. SCHÉMAS & MODÈLES MONGOOSE
// ==========================================

// Schéma Utilisateur
const userSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  password: { type: String, required: true },
  city: { type: String, default: 'Lubumbashi' },
  role: { type: String, enum: ['Gratuit', 'Premium', 'Builder', 'Founder', 'Admin'], default: 'Gratuit' },
  status: { type: String, enum: ['Actif', 'Bloqué'], default: 'Actif' }
}, { timestamps: true });

const User = mongoose.model('User', userSchema);

// Schéma Transaction
const transactionSchema = new mongoose.Schema({
  customId: { type: String, required: true, unique: true },
  transNum: { type: String, required: true },
  phone: { type: String, required: true },
  dateEnvoi: { type: String },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  userName: { type: String },
  offer: { type: String, default: 'Premium' },
  amount: { type: String, default: '15 USD' },
  channel: { type: String, default: 'Mobile Money' },
  status: { type: String, enum: ['En attente', 'Validé', 'Échoué'], default: 'En attente' }
}, { timestamps: true });

const Transaction = mongoose.model('Transaction', transactionSchema);

// Schéma Notification / Publication
const notificationSchema = new mongoose.Schema({
  title: { type: String, required: true },
  message: { type: String, required: true },
  targetSpace: { type: String, default: 'Général' }
}, { timestamps: true });

const Notification = mongoose.model('Notification', notificationSchema);


// ==========================================
// 3. MIDDLEWARES & EXPRESS CONFIG
// ==========================================
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Middleware Authentification JWT
const authenticateUser = async (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ message: 'Accès refusé. Token de session manquant.' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = await User.findById(decoded.userId).select('-password');

    if (!user) {
      return res.status(401).json({ message: 'Session invalide ou utilisateur introuvable.' });
    }

    if (user.status === 'Bloqué') {
      return res.status(403).json({ message: 'Votre compte a été suspendu par un administrateur.' });
    }

    req.user = user;
    next();
  } catch (error) {
    return res.status(401).json({ message: 'Token invalide ou expiré.' });
  }
};

// Middleware Admin
const requireAdmin = (req, res, next) => {
  if (!req.user || req.user.role !== 'Admin') {
    return res.status(403).json({ message: 'Accès réservé aux administrateurs.' });
  }
  next();
};


// ==========================================
// 4. ROUTES D'AUTHENTIFICATION
// ==========================================

// Inscription
app.post('/api/auth/register', async (req, res) => {
  try {
    const { name, email, password, city, role } = req.body;

    if (!email || !password || !name) {
      return res.status(400).json({ message: 'Nom, e-mail et mot de passe requis.' });
    }

    const existingUser = await User.findOne({ email: email.toLowerCase() });
    if (existingUser) {
      return res.status(400).json({ message: 'Un compte existe déjà avec cet e-mail.' });
    }

    // Hachage du mot de passe
    const hashedPassword = await bcrypt.hash(password, 10);

    const newUser = new User({
      name,
      email,
      password: hashedPassword,
      city: city || 'Lubumbashi',
      role: role || 'Gratuit'
    });

    await newUser.save();

    // Générer le token JWT
    const token = jwt.sign({ userId: newUser._id }, JWT_SECRET, { expiresIn: '7d' });

    res.status(201).json({
      message: 'Compte créé avec succès !',
      access_token: token,
      user: {
        id: newUser._id,
        name: newUser.name,
        email: newUser.email,
        role: newUser.role
      }
    });
  } catch (error) {
    console.error('Erreur Inscription:', error);
    res.status(500).json({ message: 'Erreur serveur lors de l\'inscription.' });
  }
});

// Connexion
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ message: 'E-mail et mot de passe requis.' });
    }

    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user) {
      return res.status(400).json({ message: 'Identifiants incorrects.' });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: 'Identifiants incorrects.' });
    }

    if (user.status === 'Bloqué') {
      return res.status(403).json({ message: 'Votre compte a été suspendu par un administrateur.' });
    }

    const token = jwt.sign({ userId: user._id }, JWT_SECRET, { expiresIn: '7d' });

    res.json({
      message: 'Connexion réussie',
      access_token: token,
      user: {
        id: user._id,
        email: user.email,
        name: user.name,
        role: user.role,
        status: user.status
      }
    });
  } catch (error) {
    console.error('Erreur Connexion:', error);
    res.status(500).json({ message: 'Erreur serveur lors de la connexion.' });
  }
});


// ==========================================
// 5. ROUTES PAIEMENTS (UTILISATEUR)
// ==========================================

app.post('/api/payments/submit', authenticateUser, async (req, res) => {
  try {
    const { offer, phone, transNum } = req.body;

    if (!phone || !transNum) {
      return res.status(400).json({ message: 'Le numéro de téléphone et l\'ID de transaction sont requis.' });
    }

    const now = new Date();
    const dateStr = `${now.toLocaleDateString('fr-FR')} à ${now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
    const autoId = `PAY-${Math.floor(100 + Math.random() * 900)}`;
    const amountMap = { 'Premium': '15 USD', 'Builder': '120 USD', 'Founder': '180 USD' };

    const transaction = new Transaction({
      customId: autoId,
      transNum: transNum,
      phone: phone,
      dateEnvoi: dateStr,
      userId: req.user._id,
      userName: req.user.name,
      offer: offer || 'Premium',
      amount: amountMap[offer] || '15 USD',
      channel: 'Mobile Money',
      status: 'En attente'
    });

    await transaction.save();

    res.status(201).json({
      message: 'Transaction enregistrée et transmise pour approbation.',
      transaction
    });
  } catch (error) {
    console.error('Erreur soumission transaction:', error);
    res.status(500).json({ message: 'Erreur lors de l\'enregistrement de la transaction.' });
  }
});


// ==========================================
// 6. ROUTES ADMINISTRATION (ADMIN)
// ==========================================

// Liste des transactions
app.get('/api/admin/transactions', authenticateUser, requireAdmin, async (req, res) => {
  try {
    const transactions = await Transaction.find().sort({ createdAt: -1 });
    res.json(transactions);
  } catch (error) {
    res.status(500).json({ message: 'Erreur lors de la récupération des transactions.' });
  }
});

// Approuver un paiement
app.post('/api/admin/approve-payment', authenticateUser, requireAdmin, async (req, res) => {
  try {
    const { txId } = req.body; // txId peut être customId (ex: PAY-123) ou _id

    if (!txId) {
      return res.status(400).json({ message: 'ID de transaction requis.' });
    }

    const tx = await Transaction.findOne({ $or: [{ customId: txId }, { _id: mongoose.Types.ObjectId.isValid(txId) ? txId : null }] });

    if (!tx) {
      return res.status(404).json({ message: 'Transaction introuvable.' });
    }

    tx.status = 'Validé';
    await tx.save();

    // Mettre à jour le rôle de l'utilisateur
    if (tx.userId) {
      await User.findByIdAndUpdate(tx.userId, { role: tx.offer });
    }

    res.json({
      message: `Paiement approuvé ! L'utilisateur a été passé au statut ${tx.offer}.`
    });
  } catch (error) {
    console.error('Erreur approbation:', error);
    res.status(500).json({ message: 'Erreur lors de la validation du paiement.' });
  }
});

// Liste des utilisateurs
app.get('/api/admin/users', authenticateUser, requireAdmin, async (req, res) => {
  try {
    const users = await User.find().select('-password').sort({ createdAt: -1 });
    res.json(users);
  } catch (error) {
    res.status(500).json({ message: 'Erreur chargement utilisateurs.' });
  }
});

// Bloquer / Débloquer un utilisateur
app.post('/api/admin/toggle-block-user', authenticateUser, requireAdmin, async (req, res) => {
  try {
    const { userId, newStatus } = req.body; // newStatus: 'Actif' ou 'Bloqué'

    await User.findByIdAndUpdate(userId, { status: newStatus });

    res.json({ message: `Statut utilisateur modifié en : ${newStatus}` });
  } catch (error) {
    res.status(500).json({ message: 'Erreur lors de la modification du statut.' });
  }
});

// Diffuser une annonce / notification
app.post('/api/admin/broadcast', authenticateUser, requireAdmin, async (req, res) => {
  try {
    const { title, message, targetSpace } = req.body;

    if (!title || !message) {
      return res.status(400).json({ message: 'Titre et message requis.' });
    }

    const notification = new Notification({
      title,
      message,
      targetSpace: targetSpace || 'Général'
    });

    await notification.save();

    res.json({ message: 'Notification et publication diffusées avec succès.' });
  } catch (error) {
    res.status(500).json({ message: 'Erreur lors de la diffusion.' });
  }
});


// ==========================================
// 7. ROUTE SERVEUR STATIQUE (FRONT-END SPA)
// ==========================================
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ==========================================
// 8. DÉMARRAGE DU SERVEUR
// ==========================================
app.listen(PORT, () => {
  console.log(`⚡ Serveur AfriTech MongoDB démarré sur http://localhost:${PORT}`);
});
