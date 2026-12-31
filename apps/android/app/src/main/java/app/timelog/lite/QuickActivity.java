package app.timelog.lite;

import android.app.Activity;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;

/** The box over whatever is on screen: type, press Done, gone. */
public class QuickActivity extends Activity {
    private EditText box;

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        FrameLayout root = new FrameLayout(this);
        root.setOnClickListener(v -> finish());
        root.setFitsSystemWindows(true);
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL); panel.setBackgroundResource(R.drawable.panel); panel.setPadding(dp(14), dp(14), dp(14), dp(14)); panel.setClickable(true);

        LinearLayout row = new LinearLayout(this);
        box = new EditText(this);
        box.setHint("What are you doing now?"); box.setHintTextColor(getColor(R.color.dim)); box.setTextColor(getColor(R.color.text)); box.setTextSize(16);
        box.setBackgroundResource(R.drawable.box); box.setPadding(dp(14), 0, dp(14), 0); box.setSingleLine(true);
        box.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES | InputType.TYPE_TEXT_FLAG_AUTO_CORRECT);
        box.setImeOptions(EditorInfo.IME_ACTION_DONE);
        box.setOnEditorActionListener((v, a, e) -> { if (a == EditorInfo.IME_ACTION_DONE || e != null && e.getAction() == 0) log(box.getText().toString()); return true; });
        row.addView(box, new LinearLayout.LayoutParams(0, dp(50), 1));
        TextView go = new TextView(this);
        go.setText("Log"); go.setTextColor(0xff0b1220); go.setTextSize(16); go.setGravity(Gravity.CENTER); go.setBackgroundResource(R.drawable.primary);
        go.setContentDescription("Log"); go.setOnClickListener(v -> log(box.getText().toString()));
        LinearLayout.LayoutParams gp = new LinearLayout.LayoutParams(dp(72), dp(50)); gp.setMarginStart(dp(8));
        row.addView(go, gp); panel.addView(row);

        JSONArray quick = Core.array(this, "quick");
        LinearLayout line = null;
        for (int i = 0; i < quick.length(); i++) {
            if (i % 3 == 0) { line = new LinearLayout(this); LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, dp(46)); p.topMargin = dp(i == 0 ? 8 : 0); panel.addView(line, p); }
            TextView chip = new TextView(this, null, 0, R.style.Chip); String text = quick.optString(i);
            chip.setText(text); chip.setOnClickListener(v -> log(text));
            LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -1, 1); p.setMargins(dp(3), dp(3), dp(3), dp(3));
            line.addView(chip, p);
        }
        FrameLayout.LayoutParams pp = new FrameLayout.LayoutParams(-1, -2, Gravity.TOP); pp.setMargins(dp(12), dp(70), dp(12), 0);
        root.addView(panel, pp); setContentView(root);
        box.requestFocus();
    }

    private void log(String text) {
        text = text.trim(); if (text.isEmpty()) return;
        Core.log(this, text, getIntent().getStringExtra("question"));
        finish();
    }

    @Override protected void onNewIntent(android.content.Intent i) { super.onNewIntent(i); setIntent(i); }
}
