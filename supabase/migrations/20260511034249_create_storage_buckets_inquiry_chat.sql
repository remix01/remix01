
-- Create inquiry-attachments bucket (for concierge uploads: images, videos, audio)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'inquiry-attachments',
  'inquiry-attachments',
  true,
  104857600,
  ARRAY[
    'image/jpeg','image/png','image/webp','image/gif',
    'video/mp4','video/quicktime','video/avi','video/mov','video/webm',
    'audio/mpeg','audio/mp4','audio/wav','audio/ogg','audio/webm','audio/aac'
  ]
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Create chat-attachments bucket (for agent chat: images, videos, audio, pdf)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'chat-attachments',
  'chat-attachments',
  true,
  104857600,
  ARRAY[
    'image/jpeg','image/png','image/webp','image/gif',
    'video/mp4','video/quicktime','video/avi','video/mov','video/webm',
    'audio/mpeg','audio/mp4','audio/wav','audio/ogg','audio/webm','audio/aac',
    'application/pdf'
  ]
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- RLS: allow anyone (including anon) to upload to inquiry-attachments
CREATE POLICY "inquiry-attachments: anyone can upload"
  ON storage.objects FOR INSERT
  TO public
  WITH CHECK (bucket_id = 'inquiry-attachments');

CREATE POLICY "inquiry-attachments: public read"
  ON storage.objects FOR SELECT
  TO public
  USING (bucket_id = 'inquiry-attachments');

CREATE POLICY "inquiry-attachments: owner delete"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (bucket_id = 'inquiry-attachments' AND auth.uid()::text = (storage.foldername(name))[1]);

-- RLS: allow anyone (including anon) to upload to chat-attachments
CREATE POLICY "chat-attachments: anyone can upload"
  ON storage.objects FOR INSERT
  TO public
  WITH CHECK (bucket_id = 'chat-attachments');

CREATE POLICY "chat-attachments: public read"
  ON storage.objects FOR SELECT
  TO public
  USING (bucket_id = 'chat-attachments');

CREATE POLICY "chat-attachments: owner delete"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (bucket_id = 'chat-attachments' AND auth.uid()::text = (storage.foldername(name))[1]);
