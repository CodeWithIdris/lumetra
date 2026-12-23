const base = "https://tkmnbedbxhvlsgvkzclz.supabase.co";
const key = "sb_publishable_3UYFIkvWW2BjMVQKoxqH5g_PwXQGfQY";
const email = "researchreadyservices+lumetra-onboarding-20261203-a7c4@gmail.com";
const redirect = "https://lumetra.idridkoladeaderoju.workers.dev/login";
const r = await fetch(`${base}/auth/v1/recover?redirect_to=${encodeURIComponent(redirect)}`, {
  method: "POST",
  headers: { apikey: key, "content-type": "application/json" },
  body: JSON.stringify({ email }),
});
console.log(JSON.stringify({ recoveryRequestAccepted: r.ok, httpStatus: r.status }));
