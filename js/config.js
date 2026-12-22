// Scouts Bible Study — member portal connection settings.
//
// Find both values in Supabase: Project Settings -> API (or "API Keys").
// The "anon" / "publishable" key is MEANT to be public. It cannot read
// anything on its own; the database security rules decide what each
// signed-in member can see. NEVER put the "service_role" / "secret" key here.

window.SBS_CONFIG = {
  url: "https://efwntysgetwjpejwvewp.supabase.co/rest/v1/",
  anonKey: "sb_publishable_mNX81bZ2P2gPRk9169ssOw_D6GjtdHA",
};
