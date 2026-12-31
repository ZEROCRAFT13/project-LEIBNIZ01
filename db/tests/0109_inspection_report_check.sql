-- ---------- 検査成績書のチェック項目（0109_inspection_report_check） ----------
SELECT pg_temp.check((SELECT jsonb_array_length(value -> 'final') = 6 AND value -> 'final' -> 5 = '{"label": "検査成績書を刷って箱に入れた", "na": true}'::jsonb
    AND value -> 'final' -> 0 ->> 'label' = '外観（傷・汚れ・指紋）' FROM core.settings WHERE key = 'inspection.checklist'),
  '③のチェック項目の最後に、検査成績書が1つ足されている');
