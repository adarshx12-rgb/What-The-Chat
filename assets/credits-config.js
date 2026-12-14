/* Public Supabase settings. The anon key is designed to be public: Row Level
 * Security in supabase/migrations decides what it can do. Never put the
 * service_role key or Razorpay secrets in this file. */
window.WTC_CONFIG = {
  supabaseUrl: 'https://qmlhbpwbhcdefwbixcrh.supabase.co',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFtbGhicHdiaGNkZWZ3Yml4Y3JoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTEyMjE0MDYsImV4cCI6MjEwNjc5NzQwNn0.Vn-Qk4-_wGJoqdGQ15SzHrG38uSxydEpbF7SEknG3RA',
  // Display prices. The amounts actually charged live in Razorpay (plans) and
  // supabase/functions/_shared/razorpay.ts (CREDIT_PACK); keep them in sync.
  prices: {
    // INR prices include 18% GST: what is shown is exactly what is charged.
    INR: { month: '₹199', year: '₹1,599', pack: '₹99' },
    USD: { month: '$8', year: '$64', pack: '$2.99' },
  },
  packCredits: 100,
  // Google sign-in that returns to our own pages, so Google shows
  // textingstudio.com instead of the Supabase address. The client ID is public.
  // Each address must also be an authorised redirect URI in Google Cloud;
  // anywhere else (localhost, previews) the Supabase redirect is used.
  googleClientId: '147143597872-ef644l38o5un2kusahrp8qaatj8v7scf.apps.googleusercontent.com',
  googleRedirects: ['https://textingstudio.com/', 'https://textingstudio.com/app/'],
  // Cloudflare Turnstile (invisible) site key. Public by design; the secret
  // key lives only in Supabase (Authentication > Attack Protection).
  turnstileSiteKey: '0x4AAAAAAFrz__IiOhsFQkSD',
};
