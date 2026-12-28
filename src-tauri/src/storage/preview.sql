SELECT
    a.id, a.kind, a.title, a.created_at, a.favorite, a.pinned,
    c.mode, COALESCE(c.width, b.width), COALESCE(c.height, b.height),
    substr(b.text_content, 1, 121),
    CASE
        WHEN c.content_version <> c.rendered_version THEN NULL
        WHEN c.annotated_path IS NOT NULL THEN c.annotated_path
        ELSE COALESCE(c.editor_base_path,c.path, b.path)
    END,
    COALESCE(c.preview_path, b.preview_path),
    a.source_app_name, a.source_app_bundle_id, a.source_app_icon_path, c.gif_info,
    CASE
        WHEN ?1 = '' THEN NULL
        -- 来源和标题也能命中。只从正文取片段，纯来源命中时返回 NULL。
        WHEN b.content_type = 'text' THEN
            substr(b.text_content, max(1, nullif(instr(CASE WHEN ?4 THEN lower(b.text_content) ELSE b.text_content END,
                coalesce((
                    SELECT term.value FROM json_each(?2) AS term
                    WHERE instr(lower(a.title), term.value) = 0
                      AND instr(lower(coalesce(a.source_app_name, '')), term.value) = 0
                    LIMIT 1
                ), lower(?1))
            ), 0) - 14), 121)
        ELSE substr(a.search_text, max(1, instr(CASE WHEN ?4 THEN lower(a.search_text) ELSE a.search_text END,lower(?1))-14), 120)
    END
FROM activities a
LEFT JOIN capture_details c ON c.activity_id = a.id
LEFT JOIN clipboard_details b ON b.activity_id = a.id
WHERE a.id IN (SELECT value FROM json_each(?3))
