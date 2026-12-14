package org.pockethub;

import android.app.Activity;
import android.os.Bundle;
import android.widget.*;
import android.webkit.*;
import java.net.URI;

public class MainActivity extends Activity {
    WebView browser;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        connect();
    }
    void connect() {
        LinearLayout panel=new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(48,100,48,40);
        TextView title=new TextView(this);
        title.setText("Pocket Hub\n连接自己的电脑");
        title.setTextSize(26);
        panel.addView(title);
        EditText entry=new EditText(this);
        entry.setHint("https://电脑的私有域名");
        entry.setSingleLine(true);
        entry.setInputType(android.text.InputType.TYPE_CLASS_TEXT|android.text.InputType.TYPE_TEXT_VARIATION_URI);
        panel.addView(entry);
        Button button=new Button(this);
        button.setText("打开控制中心");
        panel.addView(button);
        TextView help=new TextView(this);
        help.setText("只输入自己配置的 HTTPS 地址。核对域名后再输入连接码。返回键可更换电脑。");
        panel.addView(help);
        setContentView(panel);
        button.setOnClickListener(v->{
            try {
                URI uri=URI.create(entry.getText().toString().trim());
                if(!"https".equals(uri.getScheme())||uri.getHost()==null||uri.getRawUserInfo()!=null||
                   uri.getRawQuery()!=null||uri.getFragment()!=null||!uri.getPath().matches("/?"))
                    throw new IllegalArgumentException();
                String url="https://"+uri.getRawAuthority()+"/";
                browser=new WebView(this);
                browser.getSettings().setAllowFileAccess(false);
                browser.getSettings().setAllowContentAccess(false);
                browser.getSettings().setJavaScriptEnabled(true);
                browser.setWebViewClient(new WebViewClient(){
                    public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest r){
                        return !url.equals(r.getUrl().toString());
                    }
                });
                setContentView(browser);
                browser.loadUrl(url);
            } catch(IllegalArgumentException e){entry.setError("请输入有效的 HTTPS 根地址");}
        });
    }
    public void onBackPressed(){
        if(browser==null){super.onBackPressed();return;}
        connect();
        browser.destroy();
        browser=null;
    }
}
