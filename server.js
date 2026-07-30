const express = require('express');
const cors = require('cors');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;


const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('❌ Erreur : SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY manquant dans le fichier .env');
  process.exit(1);
}


const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false }
});

const supabasePublic = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

app.use(cors());
app.use(express.json());


app.use(express.static(path.join(__dirname, 'public')));


const authenticateUser = async (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ message: 'Accès refusé. Token de session manquant.' });
  }

  const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);

  if (error || !user) {
    return res.status(401).json({ message: 'Session invalide ou expirée.' });
  }

  req.user = user;
  next();
};
 ---
const requireAdmin = async (req, res, next) => {
  const { data: profile, error } = await supabaseAdmin
    .from('profiles')
    .select('role')
    .eq('id', req.user.id)
    .single();

  if (error || !profile || profile.role !== 'Admin') {
    return res.status(403).json({ message: 'Accès réservé aux administrateurs.' });
  }

  next();
};


app.post('/api/auth/register', async (req, res) => {
  const { name, email, password, city } = req.body;

  if (!email || !password || !name) {
    return res.status(400).json({ message: 'Nom, e-mail et mot de passe requis.' });
  }

  // 
  const { data, error } = await supabasePublic.auth.signUp({ email, password });

  if (error) {
    return res.status(400).json({ message: error.message });
  }

  if (data.user) {
    
    const { error: profileError } = await supabaseAdmin
      .from('profiles')
      .insert([{
        id: data.user.id,
        name: name,
        email: email,
        city: city || 'Lubumbashi',
        role: 'Gratuit',
        status: 'Actif'
      }]);

    if (profileError) {
      console.error('Erreur création profil:', profileError);
    }
  }

  res.status(201).json({
    message: 'Compte créé avec succès !',
    session: data.session,
    user: data.user
  });
});


app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ message: 'E-mail et mot de passe requis.' });
  }

  const { data, error } = await supabasePublic.auth.signInWithPassword({ email, password });

  if (error) {
    return res.status(400).json({ message: 'Identifiants incorrects.' });
  }

  // Récupérer le profil utilisateur
  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .eq('id', data.user.id)
    .single();

  if (profile && profile.status === 'Bloqué') {
    return res.status(403).json({ message: 'Votre compte a été suspendu par un administrateur.' });
  }

  res.json({
    message: 'Connexion réussie',
    access_token: data.session.access_token,
    user: {
      id: data.user.id,
      email: data.user.email,
      name: profile ? profile.name : data.user.email,
      role: profile ? profile.role : 'Gratuit'
    }
  });
});


app.post('/api/payments/submit', authenticateUser, async (req, res) => {
  const { offer, phone, transNum } = req.body;

  if (!phone || !transNum) {
    return res.status(400).json({ message: 'Le numéro de téléphone et l\'ID de transaction sont requis.' });
  }

  // Récupérer le nom de l'utilisateur
  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('name')
    .eq('id', req.user.id)
    .single();

  const now = new Date();
  const dateStr = `${now.toLocaleDateString('fr-FR')} à ${now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
  const autoId = `PAY-${Math.floor(100 + Math.random() * 900)}`;
  const amountMap = { 'Premium': '15 USD', 'Builder': '120 USD', 'Founder': '180 USD' };

  const { data, error } = await supabaseAdmin
    .from('transactions')
    .insert([{
      id: autoId,
      trans_num: transNum,
      phone: phone,
      date_envoi: dateStr,
      user_id: req.user.id,
      user_name: profile ? profile.name : req.user.email,
      offer: offer || 'Premium',
      amount: amountMap[offer] || '15 USD',
      channel: 'Mobile Money',
      status: 'En attente'
    }])
    .select()
    .single();

  if (error) {
    console.error('Erreur insertion transaction:', error);
    return res.status(500).json({ message: 'Erreur lors de l\'enregistrement de la transaction.' });
  }

  res.status(201).json({
    message: 'Transaction enregistrée et transmise pour approbation.',
    transaction: data
  });
});


app.get('/api/admin/transactions', authenticateUser, requireAdmin, async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from('transactions')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    return res.status(500).json({ message: 'Erreur récupération des transactions.' });
  }

  res.json(data);
});


app.post('/api/admin/approve-payment', authenticateUser, requireAdmin, async (req, res) => {
  const { txId } = req.body;

  if (!txId) {
    return res.status(400).json({ message: 'ID de transaction requis.' });
  }

  
  const { data: tx, error: txError } = await supabaseAdmin
    .from('transactions')
    .select('*')
    .eq('id', txId)
    .single();

  if (txError || !tx) {
    return res.status(404).json({ message: 'Transaction introuvable.' });
  }

  
  await supabaseAdmin
    .from('transactions')
    .update({ status: 'Validé' })
    .eq('id', txId);


  if (tx.user_id) {
    await supabaseAdmin
      .from('profiles')
      .update({ role: tx.offer })
      .eq('id', tx.user_id);
  }

  res.json({
    message: `Paiement approuvé ! L'utilisateur a été passé en statut ${tx.offer}.`
  });
});


app.get('/api/admin/users', authenticateUser, requireAdmin, async (req, res) => {
  const { data, error } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) return res.status(500).json({ message: 'Erreur chargement utilisateurs.' });

  res.json(data);
});


app.post('/api/admin/toggle-block-user', authenticateUser, requireAdmin, async (req, res) => {
  const { userId, newStatus } = req.body; // newStatus: 'Actif' ou 'Bloqué'

  const { error } = await supabaseAdmin
    .from('profiles')
    .update({ status: newStatus })
    .eq('id', userId);

  if (error) return res.status(500).json({ message: 'Erreur mise à jour statut utilisateur.' });

  res.json({ message: `Statut utilisateur modifié en : ${newStatus}` });
});


app.post('/api/admin/broadcast', authenticateUser, requireAdmin, async (req, res) => {
  const { title, message, targetSpace } = req.body;

  if (!title || !message) {
    return res.status(400).json({ message: 'Titre et message requis.' });
  }

  
  await supabaseAdmin
    .from('notifications')
    .insert([{ title, message, target_space: targetSpace || 'Général' }]);

  res.json({ message: 'Notification et publication diffusées avec succès.' });
});


app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});


app.listen(PORT, () => {
  console.log(`⚡ Serveur AfriTech Supabase démarré sur http://localhost:${PORT}`);
});
