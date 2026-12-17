package org.pockethub;

import android.app.Activity;
import android.os.Bundle;
import android.widget.*;
import android.webkit.*;
import java.net.URI;
import android.content.Intent;
import android.net.Uri;
import java.net.HttpURLConnection;
import java.net.URL;
import java.io.InputStream;
import java.io.OutputStream;

public class MainActivity extends Activity {
    WebView browser;
    String connectedOrigin, pendingDownload;
    boolean saving;
    void saveDownload(String address) {
        try {
            URI target=URI.create(address), origin=URI.create(connectedOrigin);
            if(!origin.getScheme().equals(target.getScheme())||!origin.getRawAuthority().equals(target.getRawAuthority())||!target.getPath().matches("/downloads/[a-f0-9]{48}"))return;
            if(pendingDownload!=null||saving){Toast.makeText(this,"请先完成当前文件保存",Toast.LENGTH_SHORT).show();return;}
            String name=Uri.parse(address).getQueryParameter("name");
            if(name==null)name="download";
            name=name.replaceAll("[\\\\/\\r\\n]","_");
            pendingDownload=address;
            Intent save=new Intent(Intent.ACTION_CREATE_DOCUMENT);
            save.addCategory(Intent.CATEGORY_OPENABLE);
            save.setType("application/octet-stream");
            save.putExtra(Intent.EXTRA_TITLE,name);
            startActivityForResult(save,100);
        }catch(Exception e){pendingDownload=null;Toast.makeText(this,"无法打开文件保存窗口",Toast.LENGTH_LONG).show();}
    }
    @Override protected void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);
        if(request!=100)return;
        String address=pendingDownload;pendingDownload=null;
        if(result!=RESULT_OK||data==null||data.getData()==null||address==null)return;
        Uri destination=data.getData();saving=true;
        Toast.makeText(this,"正在保存文件…",Toast.LENGTH_SHORT).show();
        new Thread(()->{
            HttpURLConnection connection=null;
            String message;
            try{
                connection=(HttpURLConnection)new URL(address).openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(30000);connection.setReadTimeout(60000);
                if(connection.getResponseCode()!=200)throw new Exception("下载链接已失效，请重新下载");
                try(InputStream input=connection.getInputStream();OutputStream output=getContentResolver().openOutputStream(destination,"w")){
                    if(output==null)throw new Exception("无法写入所选位置");
                    byte[] buffer=new byte[32768];int count;long total=0;
                    while((count=input.read(buffer))!=-1){total+=count;if(total>100L*1024*1024)throw new Exception("文件超过 100 MB");output.write(buffer,0,count);}
                }
                message="文件已保存，可在手机文件管理中打开";
            }catch(Exception e){message="保存失败，请重新下载："+e.getMessage();}
            finally{if(connection!=null)connection.disconnect();}
            String notice=message;
            runOnUiThread(()->{saving=false;Toast.makeText(this,notice,Toast.LENGTH_LONG).show();});
        }).start();
    }
    public void onCreate(Bundle state) {
        super.onCreate(state);
        connect();
    }
    void connect() {
        LinearLayout panel=new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(48,100,48,40);
        TextView title=new TextView(this);
        title.setText("ARACAT\n连接自己的电脑");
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
                connectedOrigin=url;
                browser=new WebView(this);
                browser.getSettings().setAllowFileAccess(false);
                browser.getSettings().setAllowContentAccess(false);
                browser.getSettings().setJavaScriptEnabled(true);
                browser.setDownloadListener((address,agent,disposition,mime,size)->saveDownload(address));
                browser.setWebViewClient(new WebViewClient(){
                    public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest r){
                        if(r.isForMainFrame()&&r.getUrl().getPath()!=null&&r.getUrl().getPath().startsWith("/downloads/")){saveDownload(r.getUrl().toString());return true;}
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
