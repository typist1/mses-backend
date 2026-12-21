import mammoth from 'mammoth';
import { extractText as extractPDFText } from 'unpdf';
import { supabase } from '../../supabase.js';
import { getSupabaseUserId } from '../services/userUtils.js';
import { parseResume, RESUME_CHAR_LIMIT } from '../services/llmService.js';
import { ParseResumeSchema } from '../schemas/llmSchemas.js';

const resumeController = {
  async listResumes(req, res) {
    try {
      const userId = await getSupabaseUserId(req.user.uid);

      const { data: resumes, error } = await supabase
        .from('resumes')
        .select('*')
        .eq('user_id', userId)
        .order('sort_order', { ascending: true, nullsFirst: false })
        .order('created_at', { ascending: false });

      if (error) {
        console.error('Error fetching resumes:', error);
        return res.status(500).json({ error: 'Failed to fetch resumes' });
      }

      res.json({ resumes });
    } catch (error) {
      console.error('Error in GET /resumes:', error);
      res.status(500).json({ error: error.message || 'Internal server error' });
    }
  },

  async uploadResume(req, res) {
    try {
      const userId = await getSupabaseUserId(req.user.uid);
      const file = req.file;

      if (!file) {
        return res.status(400).json({ error: 'No file uploaded' });
      }

      const { data: dupCheck } = await supabase
        .from('resumes')
        .select('id')
        .eq('user_id', userId)
        .eq('file_name', file.originalname)
        .maybeSingle();
      if (dupCheck) {
        return res.status(409).json({ error: `A resume named "${file.originalname}" already exists. Rename your file before uploading.` });
      }

      const timestamp = Date.now();
      const fileName = `${timestamp}-${file.originalname}`;
      const filePath = `${userId}/${fileName}`;

      const { error: uploadError } = await supabase.storage
        .from('Resumes')
        .upload(filePath, file.buffer, { contentType: file.mimetype, upsert: false });

      if (uploadError) {
        console.error('Error uploading to storage:', JSON.stringify(uploadError));
        return res.status(500).json({ error: 'Failed to upload file to storage', detail: uploadError.message });
      }

      const { data: resume, error: dbError } = await supabase
        .from('resumes')
        .insert({
          user_id: userId,
          file_name: file.originalname,
          file_path: filePath,
          file_size: file.size,
          is_active: false,
        })
        .select()
        .single();

      if (dbError) {
        console.error('Error creating database record:', dbError);
        await supabase.storage.from('Resumes').remove([filePath]);
        return res.status(500).json({ error: 'Failed to save resume information' });
      }

      res.status(201).json({ message: 'Resume uploaded successfully', resume });
    } catch (error) {
      console.error('Error in POST /resumes/upload:', error);
      res.status(500).json({ error: error.message || 'Internal server error', detail: error.message });
    }
  },

  async reorderResumes(req, res) {
    try {
      const userId = await getSupabaseUserId(req.user.uid);
      const { items } = req.body;

      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'items array required' });
      }

      const ids = items.map((i) => i.id);
      const { data: owned } = await supabase
        .from('resumes')
        .select('id')
        .eq('user_id', userId)
        .in('id', ids);

      const ownedSet = new Set((owned || []).map((r) => r.id));

      for (const item of items) {
        if (!ownedSet.has(item.id)) continue;
        await supabase
          .from('resumes')
          .update({ sort_order: item.sort_order })
          .eq('id', item.id);
      }

      res.json({ message: 'Order updated' });
    } catch (error) {
      console.error('Error in PUT /resumes/reorder:', error);
      res.status(500).json({ error: error.message || 'Internal server error' });
    }
  },

  async deleteResume(req, res) {
    try {
      const userId = await getSupabaseUserId(req.user.uid);
      const resumeId = req.params.id;

      const { data: resume, error: fetchError } = await supabase
        .from('resumes')
        .select('*')
        .eq('id', resumeId)
        .eq('user_id', userId)
        .single();

      if (fetchError || !resume) {
        return res.status(404).json({ error: 'Resume not found' });
      }

      const { error: storageError } = await supabase.storage
        .from('Resumes')
        .remove([resume.file_path]);

      if (storageError) {
        console.error('Error deleting from storage:', storageError);
        return res.status(500).json({ error: 'Failed to delete resume file' });
      }

      const { error: dbError } = await supabase
        .from('resumes')
        .delete()
        .eq('id', resumeId)
        .eq('user_id', userId);

      if (dbError) {
        console.error('Error deleting from database:', dbError);
        return res.status(500).json({ error: 'Failed to delete resume' });
      }

      res.json({ message: 'Resume deleted successfully' });
    } catch (error) {
      console.error('Error in DELETE /resumes/:id:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  async downloadResume(req, res) {
    try {
      const userId = await getSupabaseUserId(req.user.uid);
      const resumeId = req.params.id;

      const { data: resume, error: fetchError } = await supabase
        .from('resumes')
        .select('*')
        .eq('id', resumeId)
        .eq('user_id', userId)
        .single();

      if (fetchError || !resume) {
        return res.status(404).json({ error: 'Resume not found' });
      }

      const { data: signedUrlData, error: urlError } = await supabase.storage
        .from('Resumes')
        .createSignedUrl(resume.file_path, 60);

      if (urlError || !signedUrlData) {
        console.error('Error creating signed URL:', urlError);
        return res.status(500).json({ error: 'Failed to generate download link' });
      }

      const fileResponse = await fetch(signedUrlData.signedUrl);
      if (!fileResponse.ok) {
        return res.status(500).json({ error: 'Failed to fetch file' });
      }

      const buffer = await fileResponse.arrayBuffer();

      res.setHeader(
        'Content-Type',
        resume.file_name.endsWith('.pdf')
          ? 'application/pdf'
          : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${resume.file_name}"`);
      res.setHeader('Content-Length', buffer.byteLength);
      res.send(Buffer.from(buffer));
    } catch (error) {
      console.error('Error in GET /resumes/:id/download:', error);
      res.status(500).json({ error: error.message || 'Internal server error' });
    }
  },

  async setActiveResume(req, res) {
    try {
      const userId = await getSupabaseUserId(req.user.uid);
      const resumeId = req.params.id;

      const { data: resume, error: fetchError } = await supabase
        .from('resumes')
        .select('id')
        .eq('id', resumeId)
        .eq('user_id', userId)
        .single();

      if (fetchError || !resume) {
        return res.status(404).json({ error: 'Resume not found' });
      }

      const { error: deactivateError } = await supabase
        .from('resumes')
        .update({ is_active: false })
        .eq('user_id', userId);

      if (deactivateError) {
        console.error('Error deactivating resumes:', deactivateError);
        return res.status(500).json({ error: 'Failed to update active resume' });
      }

      const { error: activateError } = await supabase
        .from('resumes')
        .update({ is_active: true })
        .eq('id', resumeId)
        .eq('user_id', userId);

      if (activateError) {
        console.error('Error activating resume:', activateError);
        return res.status(500).json({ error: 'Failed to set active resume' });
      }

      res.json({ message: 'Resume set as active successfully' });
    } catch (error) {
      console.error('Error in PUT /resumes/:id/active:', error);
      res.status(500).json({ error: error.message || 'Internal server error' });
    }
  },

  async updateResume(req, res) {
    try {
      const userId = await getSupabaseUserId(req.user.uid);
      const resumeId = req.params.id;

      const { data: existing, error: fetchError } = await supabase
        .from('resumes')
        .select('id')
        .eq('id', resumeId)
        .eq('user_id', userId)
        .single();

      if (fetchError || !existing) {
        return res.status(404).json({ error: 'Resume not found' });
      }

      const updates = {};
      if (req.body.parsed_resume !== undefined) {
        const validation = ParseResumeSchema.safeParse(req.body.parsed_resume);
        if (!validation.success) {
          return res.status(400).json({ error: 'Invalid parsed_resume shape', detail: validation.error.issues });
        }
        updates.parsed_resume = validation.data;
      }
      if (req.body.file_name !== undefined) updates.file_name = req.body.file_name;

      if (Object.keys(updates).length === 0) {
        return res.status(400).json({ error: 'No fields to update' });
      }

      if (updates.file_name) {
        const { data: dupCheck } = await supabase
          .from('resumes')
          .select('id')
          .eq('user_id', userId)
          .eq('file_name', updates.file_name)
          .neq('id', resumeId)
          .maybeSingle();
        if (dupCheck) {
          return res.status(409).json({ error: `A resume named "${updates.file_name}" already exists.` });
        }
      }

      const { error: updateError } = await supabase
        .from('resumes')
        .update(updates)
        .eq('id', resumeId)
        .eq('user_id', userId);

      if (updateError) {
        console.error('Error updating resume:', updateError);
        return res.status(500).json({ error: 'Failed to update resume' });
      }

      res.json({ message: 'Resume updated successfully' });
    } catch (error) {
      console.error('Error in PATCH /resumes/:id:', error);
      res.status(500).json({ error: error.message || 'Internal server error' });
    }
  },

  async replaceResumeFile(req, res) {
    try {
      const userId = await getSupabaseUserId(req.user.uid);
      const resumeId = req.params.id;

      const { data: existing, error: fetchError } = await supabase
        .from('resumes')
        .select('*')
        .eq('id', resumeId)
        .eq('user_id', userId)
        .single();

      if (fetchError || !existing) {
        return res.status(404).json({ error: 'Resume not found' });
      }

      const file = req.file;
      if (!file) return res.status(400).json({ error: 'No file uploaded' });

      const { data: dupCheck } = await supabase
        .from('resumes')
        .select('id')
        .eq('user_id', userId)
        .eq('file_name', file.originalname)
        .neq('id', resumeId)
        .maybeSingle();
      if (dupCheck) {
        return res.status(409).json({ error: `A resume named "${file.originalname}" already exists. Rename your file before uploading.` });
      }

      const timestamp = Date.now();
      const fileName = `${timestamp}-${file.originalname}`;
      const filePath = `${userId}/${fileName}`;

      const { error: uploadError } = await supabase.storage
        .from('Resumes')
        .upload(filePath, file.buffer, { contentType: file.mimetype, upsert: false });

      if (uploadError) {
        return res.status(500).json({ error: 'Failed to upload file', detail: uploadError.message });
      }

      await supabase.storage.from('Resumes').remove([existing.file_path]);

      const updates = { file_name: file.originalname, file_path: filePath, file_size: file.size };
      if (req.body.parsed_resume) {
        let parsed;
        try { parsed = JSON.parse(req.body.parsed_resume); } catch (e) {
          await supabase.storage.from('Resumes').remove([filePath]);
          return res.status(400).json({ error: 'Invalid parsed_resume JSON' });
        }
        const validation = ParseResumeSchema.safeParse(parsed);
        if (!validation.success) {
          await supabase.storage.from('Resumes').remove([filePath]);
          return res.status(400).json({ error: 'Invalid parsed_resume shape', detail: validation.error.issues });
        }
        updates.parsed_resume = validation.data;
      }

      const { data: updated, error: dbError } = await supabase
        .from('resumes')
        .update(updates)
        .eq('id', resumeId)
        .eq('user_id', userId)
        .select()
        .single();

      if (dbError) {
        await supabase.storage.from('Resumes').remove([filePath]);
        return res.status(500).json({ error: 'Failed to update resume record' });
      }

      res.json({ message: 'Resume updated successfully', resume: updated });
    } catch (error) {
      console.error('Error in PUT /resumes/:id/file:', error);
      res.status(500).json({ error: error.message || 'Internal server error' });
    }
  },

  async parseResume(req, res) {
    try {
      const userId = await getSupabaseUserId(req.user.uid);
      const resumeId = req.params.id;

      const { data: resume, error: fetchError } = await supabase
        .from('resumes')
        .select('*')
        .eq('id', resumeId)
        .eq('user_id', userId)
        .single();

      if (fetchError || !resume) {
        return res.status(404).json({ error: 'Resume not found' });
      }

      if (resume.parsed_resume && !Array.isArray(resume.parsed_resume?.skills)) {
        return res.json({ parsed_resume: resume.parsed_resume, file_name: resume.file_name });
      }

      const { data: fileBlob, error: dlError } = await supabase.storage
        .from('Resumes')
        .download(resume.file_path);

      if (dlError || !fileBlob) {
        return res.status(500).json({ error: 'Failed to download resume file' });
      }

      const buffer = Buffer.from(await fileBlob.arrayBuffer());

      let text = '';
      if (resume.file_name.endsWith('.pdf')) {
        const uint8Array = new Uint8Array(buffer);
        const { text: pdfText } = await extractPDFText(uint8Array, { mergePages: true });
        text = pdfText;
      } else {
        const result = await mammoth.extractRawText({ buffer });
        text = result.value;
      }

      if (text.trim().length < 200) {
        return res.status(400).json({ error: 'Could not extract enough text from this resume' });
      }

      if (text.length > RESUME_CHAR_LIMIT) {
        return res.status(400).json({ error: `Resume text is too long (${text.length.toLocaleString()} characters). Please ensure your resume is under ${RESUME_CHAR_LIMIT.toLocaleString()} characters.` });
      }

      const parsedResume = await parseResume(text);
      await supabase.from('resumes').update({ parsed_resume: parsedResume }).eq('id', resumeId);

      return res.json({ parsed_resume: parsedResume, file_name: resume.file_name });
    } catch (error) {
      console.error('Error in POST /resumes/:id/parse:', error);
      return res.status(500).json({ error: error.message || 'Failed to parse resume' });
    }
  },
};

export default resumeController;
