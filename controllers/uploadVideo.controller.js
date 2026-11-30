// controllers/uploadVideo.controller.js — uploads a product video to Cloudinary and returns its https URL.
import { v2 as cloudinary } from "cloudinary";

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET_KEY,
});

const uploadVideoController = async (request, response) => {
  try {
    const file = request.file;
    if (!file?.buffer) {
      return response.status(400).json({ message: "Please provide a video file", error: true, success: false });
    }
    const upload = await new Promise((resolve, reject) => {
      cloudinary.uploader
        .upload_stream({ folder: "icv-ng/product-videos", resource_type: "video" }, (err, result) => (err ? reject(err) : resolve(result)))
        .end(file.buffer);
    });
    // A poster frame Cloudinary generates for free from the same public id.
    const poster = cloudinary.url(upload.public_id, { resource_type: "video", format: "jpg", secure: true });
    return response.json({
      message: "Video uploaded successfully",
      success: true,
      error: false,
      data: { secure_url: upload.secure_url, public_id: upload.public_id, poster, bytes: upload.bytes, duration: upload.duration },
    });
  } catch (error) {
    return response.status(500).json({ message: error.message || "Video upload failed", error: true, success: false });
  }
};

export default uploadVideoController;
