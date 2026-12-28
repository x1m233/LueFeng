package com.junhaopk.game;

import android.webkit.JavascriptInterface;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** JS bridge: proxies same-origin /api/* fetch calls to the official game server. */
public class AndroidApi {
    private static final String REMOTE_BASE = "http://124.221.0.97:5555";

    @JavascriptInterface
    public String request(String method, String path, String body, String contentType) {
        HttpURLConnection conn = null;
        try {
            if (path == null || !path.startsWith("/api/")) {
                return error("bad_path");
            }
            URL url = new URL(REMOTE_BASE + path);
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(20000);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod(method == null ? "GET" : method.toUpperCase());
            conn.setRequestProperty("Accept", "application/json, text/plain, */*");
            boolean hasBody = body != null && body.length() > 0 && !"GET".equalsIgnoreCase(method);
            if (hasBody) {
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", contentType == null ? "application/json" : contentType);
                byte[] bytes = body.getBytes("UTF-8");
                conn.setFixedLengthStreamingMode(bytes.length);
                conn.getOutputStream().write(bytes);
                conn.getOutputStream().close();
            }
            int status = conn.getResponseCode();
            InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = readAll(is);
            String ct = conn.getContentType();
            if (ct == null || ct.isEmpty()) ct = "application/json; charset=utf-8";
            JSONObject out = new JSONObject();
            out.put("status", status);
            out.put("body", text);
            out.put("contentType", ct);
            return out.toString();
        } catch (Exception e) {
            return error(e.getClass().getSimpleName() + ": " + e.getMessage());
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String error(String msg) {
        try {
            JSONObject out = new JSONObject();
            out.put("status", 0);
            out.put("body", "");
            out.put("error", msg == null ? "" : msg);
            return out.toString();
        } catch (Exception ignored) {
            return "{\"status\":0,\"body\":\"\"}";
        }
    }

    private static String readAll(InputStream is) throws Exception {
        if (is == null) return "";
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) != -1) bos.write(buf, 0, n);
        is.close();
        return bos.toString("UTF-8");
    }
}