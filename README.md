# JetSki Fleet Maintenance & Morning Pre-Check App (iOS Ready)

## 1. Set Up Your Free Cloud Database (Supabase)
1. Go to [supabase.com](https://supabase.com) and create a free account + New Project.
2. Open the **SQL Editor** in the left sidebar, paste the contents of `supabase_schema.sql`, and click **Run**.
3. Go to **Project Settings → API** and copy your **Project URL** and **`anon` `public` key**.

## 2. Deploy Live Online (Vercel - Free)
1. Create a free account at [github.com](https://github.com) and upload this project folder to a new repository.
2. Go to [vercel.com](https://vercel.com), sign in with GitHub, and click **Add New → Project** to import your repository.
3. Under **Environment Variables**, add:
   - `VITE_SUPABASE_URL` = *(your Supabase Project URL)*
   - `VITE_SUPABASE_ANON_KEY` = *(your Supabase anon key)*
4. Click **Deploy**. In ~60 seconds, Vercel gives you a live URL (e.g., `https://jetski-fleet.vercel.app`).

## 3. Install on iPhone / iPad (iOS Native Mode)
1. Open your Vercel URL in **Safari** on your iPhone or iPad.
2. Tap the **Share** button (square with upward arrow) at the bottom of Safari.
3. Scroll down and tap **Add to Home Screen**.
4. The app now launches full-screen from your Home Screen with no Safari address bar, iOS numeric decimal keypads for morning hours, and live cloud sync across all mechanics' phones.
