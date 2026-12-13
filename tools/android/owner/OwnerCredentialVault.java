package __PACKAGE__;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.CookieManager;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.*;
import org.json.JSONObject;

// Passwords are never returned to JavaScript. Every use requires a strong biometric CryptoObject.
final class OwnerCredentialVault {
    static volatile int generation;
    static void clear(android.content.Context context) throws Exception {
        generation++;
        KeyStore ks=KeyStore.getInstance("AndroidKeyStore");ks.load(null);
        java.util.Enumeration<String> keys=ks.aliases();
        while(keys.hasMoreElements()){String key=keys.nextElement();if(key.startsWith("boss-"))ks.deleteEntry(key);}
        context.getSharedPreferences("boss-vault",0).edit().clear().apply();
    }
    static void run(Plugin plugin, PluginCall call, boolean enroll) {
        plugin.getActivity().runOnUiThread(()->begin(plugin,call,enroll));
    }
    private static void begin(Plugin plugin, PluginCall call, boolean enroll) {
        final int attempt=++generation;
        try {
            URI site = new URI(call.getString("site", ""));
            URI page = new URI(plugin.getBridge().getWebView().getUrl());
            if (site.getUserInfo()!=null || site.getQuery()!=null || site.getFragment()!=null ||
                !(site.getPath().isEmpty() || site.getPath().equals("/"))) throw new Exception();
            String origin = site.getScheme()+"://"+site.getRawAuthority();
            boolean local = "localhost".equals(page.getHost());
            boolean remote = "https".equals(page.getScheme()) && page.getHost().endsWith(".workers.dev") &&
                "/owner/".equals(page.getPath()) && origin.equals(page.getScheme()+"://"+page.getRawAuthority());
            if (!local && !remote) throw new Exception();
            if (!("https".equals(site.getScheme()) || ("http".equals(site.getScheme()) && local))) throw new Exception();
            String account = call.getString("account", "").trim();
            if (account.isEmpty()) throw new Exception();
            String scope = origin+"\n"+account;
            String id = "boss-"+Base64.encodeToString(java.security.MessageDigest.getInstance("SHA-256")
                .digest(scope.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP|Base64.URL_SAFE);
            android.content.SharedPreferences prefs=plugin.getContext().getSharedPreferences("boss-vault",0);
            KeyStore ks=KeyStore.getInstance("AndroidKeyStore"); ks.load(null);
            Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
            if (enroll) {
                if (ks.containsAlias(id)) ks.deleteEntry(id);
                KeyGenerator generator=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
                generator.init(new KeyGenParameterSpec.Builder(id,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setUserAuthenticationRequired(true).setInvalidatedByBiometricEnrollment(true).build());
                cipher.init(Cipher.ENCRYPT_MODE,generator.generateKey());
            } else {
                JSONObject stored=new JSONObject(prefs.getString(id,""));
                cipher.init(Cipher.DECRYPT_MODE,ks.getKey(id,null),new javax.crypto.spec.GCMParameterSpec(128,
                    Base64.decode(stored.getString("iv"),Base64.NO_WRAP)));
            }
            plugin.getActivity().runOnUiThread(()->{
                BiometricPrompt prompt=new BiometricPrompt((FragmentActivity)plugin.getActivity(),
                    ContextCompat.getMainExecutor(plugin.getContext()),new BiometricPrompt.AuthenticationCallback(){
                    @Override public void onAuthenticationError(int code,CharSequence text){ call.reject("BIOMETRIC_CANCELLED"); }
                    @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result){
                        try {
                            if(attempt!=generation || !plugin.getBridge().getWebView().getUrl().equals(page.toString()))throw new Exception();
                            Cipher authorized=result.getCryptoObject().getCipher();
                            if(enroll){
                                String password=call.getString("password","");
                                if(password.isEmpty())throw new Exception();
                                byte[] sealed=authorized.doFinal(password.getBytes(StandardCharsets.UTF_8));
                                prefs.edit().putString(id,new JSONObject().put("iv",Base64.encodeToString(authorized.getIV(),Base64.NO_WRAP))
                                    .put("data",Base64.encodeToString(sealed,Base64.NO_WRAP)).toString()).apply();
                                call.resolve();
                            } else {
                                JSONObject stored=new JSONObject(prefs.getString(id,""));
                                byte[] plain=authorized.doFinal(Base64.decode(stored.getString("data"),Base64.NO_WRAP));
                                new Thread(()->{
                                    try{
                                        HttpURLConnection conn=(HttpURLConnection)new URL(origin+"/api/owner/login").openConnection();
                                        conn.setInstanceFollowRedirects(false);conn.setConnectTimeout(10000);conn.setReadTimeout(10000);
                                        conn.setRequestMethod("POST");conn.setDoOutput(true);conn.setRequestProperty("Content-Type","application/json");
                                        conn.setRequestProperty("Origin",origin);
                                        String cookies=CookieManager.getInstance().getCookie(origin);
                                        if(cookies!=null)conn.setRequestProperty("Cookie",cookies);
                                        byte[] body=new JSONObject().put("loginId",account).put("password",new String(plain,StandardCharsets.UTF_8))
                                            .toString().getBytes(StandardCharsets.UTF_8);
                                        java.util.Arrays.fill(plain,(byte)0);
                                        try(java.io.OutputStream output=conn.getOutputStream()){output.write(body);}
                                        java.util.Arrays.fill(body,(byte)0);
                                        if(conn.getResponseCode()!=200){conn.disconnect();throw new Exception();}
                                        String response;
                                        try(java.io.InputStream input=conn.getInputStream();java.io.ByteArrayOutputStream bytes=new java.io.ByteArrayOutputStream()){
                                            byte[] buffer=new byte[4096];int count;
                                            while((count=input.read(buffer))!=-1){if(bytes.size()+count>65536)throw new Exception();bytes.write(buffer,0,count);}
                                            response=bytes.toString("UTF-8");
                                        }
                                        conn.disconnect();
                                        JSONObject json=new JSONObject(response);
                                        JSObject ret=new JSObject();ret.put("owner",json.getJSONObject("owner"));ret.put("sessionToken",json.getString("sessionToken"));
                                        plugin.getActivity().runOnUiThread(()->{
                                            if(attempt!=generation || !plugin.getBridge().getWebView().getUrl().equals(page.toString())){
                                                call.reject("PASSWORD_LOGIN_REQUIRED");return;
                                            }
                                            call.resolve(ret);
                                        });
                                    }catch(Exception e){call.reject("PASSWORD_LOGIN_REQUIRED");}
                                }).start();
                            }
                        }catch(Exception e){prefs.edit().remove(id).apply();call.reject("PASSWORD_LOGIN_REQUIRED");}
                    }
                });
                prompt.authenticate(new BiometricPrompt.PromptInfo.Builder().setTitle(call.getString("title","POSCraft"))
                    .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                    .setNegativeButtonText(call.getString("cancel","Cancel")).build(),new BiometricPrompt.CryptoObject(cipher));
            });
        } catch(Exception e){call.reject("PASSWORD_LOGIN_REQUIRED");}
    }
}
