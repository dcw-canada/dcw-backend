const fastify = require("fastify")({ logger: true });
const mongoose = require("mongoose");
const path = require("path");
const fs = require("fs");
require("dotenv").config();
const multipart = require("@fastify/multipart");
const { v2: cloudinary } = require("cloudinary");
const crypto = require("crypto");

const Service = require("./models/Service");
const Inquiry = require("./models/Inquiry");
const Quote = require("./models/Quote");
const Partner = require("./models/Partner");
const RateSheet = require("./models/RateSheet");
const Booking = require("./models/Booking"); // NEW
const Blog = require("./models/Blog");
const Admin = require("./models/Admin");
const { seedBlogsIfEmpty } = require("./seedBlogs");
const { parseRateSheet } = require("./lib/parseRateSheet");

// Cloudinary Configuration
if (process.env.CLOUDINARY_CLOUD_NAME) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
}

// Local Uploads Folder & Static Serving
const uploadDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

fastify.register(require("@fastify/static"), {
  root: uploadDir,
  prefix: "/uploads/",
});


// --- CORS CONFIGURATION ---
// 1. Split by comma and trim any accidental spaces
const allowedOrigins = process.env.CORS_ORIGINS
  ? process.env.CORS_ORIGINS.split(",").map((origin) => origin.trim())
  : ["http://localhost:3000"];

fastify.register(require("@fastify/cors"), {
  // 2. Use a function to dynamically allow origins
  origin: (origin, cb) => {
    // Allow requests with no origin (like mobile apps, curl, Postman)
    if (!origin) {
      cb(null, true);
      return;
    }
    
    // Check if the origin is in our allowed list
    if (allowedOrigins.includes(origin)) {
      cb(null, true);
    } else {
      fastify.log.warn(`Blocked by CORS: ${origin}`);
      cb(new Error("Not allowed by CORS"), false);
    }
  },
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  credentials: true,
});

fastify.register(multipart, {
  limits: { fileSize: 10 * 1024 * 1024 },
});

// --- SERVICES ---
fastify.get("/api/services", async (request, reply) => await Service.find());
fastify.post("/api/services", async (request, reply) => {
  const newService = new Service(request.body);
  await newService.save();
  return reply.code(201).send(newService);
});

// --- CONTACT INQUIRIES ---
fastify.post("/api/contact", async (request, reply) => {
  try {
    const body = request.body || {};
    if (body._gotcha)
      return reply.code(201).send({ message: "Inquiry received" });
    const newInquiry = new Inquiry({
      name: body.name,
      company: body.company,
      email: body.email,
      phone: body.phone,
      service: body.service,
      message: body.message,
      ipAddress: request.ip || "",
      userAgent: request.headers["user-agent"] || "",
    });
    await newInquiry.save();
    return reply.code(201).send({
      success: true,
      message: "Inquiry received",
      inquiryId: newInquiry._id,
    });
  } catch (err) {
    return reply.code(400).send({ success: false, error: err.message });
  }
});

fastify.get("/api/inquiries", async (request, reply) => {
  try {
    const { status, search, page = 1, limit = 50 } = request.query || {};
    const filter = {};
    if (status) filter.status = status.toUpperCase();
    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: "i" } },
        { company: { $regex: search, $options: "i" } },
        { email: { $regex: search, $options: "i" } },
        { phone: { $regex: search, $options: "i" } },
        { message: { $regex: search, $options: "i" } },
      ];
    }
    const lim = Math.min(Number(limit) || 50, 200);
    const pg = Math.max(Number(page) || 1, 1);
    const skip = (pg - 1) * lim;
    const [items, total, newCount] = await Promise.all([
      Inquiry.find(filter).sort({ createdAt: -1 }).skip(skip).limit(lim),
      Inquiry.countDocuments(filter),
      Inquiry.countDocuments({ status: "NEW" }),
    ]);
    return reply.send({
      success: true,
      total,
      page: pg,
      pages: Math.ceil(total / lim) || 1,
      newCount,
      inquiries: items,
    });
  } catch (err) {
    return reply.code(500).send({ success: false, error: err.message });
  }
});

fastify.get("/api/inquiries/:id", async (request, reply) => {
  try {
    const inquiry = await Inquiry.findById(request.params.id);
    if (!inquiry) return reply.code(404).send({ error: "Inquiry not found" });
    return inquiry;
  } catch (err) {
    return reply.code(400).send({ error: "Invalid inquiry id" });
  }
});

fastify.patch("/api/inquiries/:id", async (request, reply) => {
  try {
    const update = {};
    if (request.body?.status) update.status = request.body.status;
    if (request.body?.notes !== undefined) update.notes = request.body.notes;
    const updated = await Inquiry.findByIdAndUpdate(request.params.id, update, {
      new: true,
      runValidators: true,
    });
    if (!updated) return reply.code(404).send({ error: "Inquiry not found" });
    return updated;
  } catch (err) {
    return reply.code(400).send({ error: err.message });
  }
});

fastify.delete("/api/inquiries/:id", async (request, reply) => {
  try {
    const deleted = await Inquiry.findByIdAndDelete(request.params.id);
    if (!deleted) return reply.code(404).send({ error: "Inquiry not found" });
    return { success: true };
  } catch (err) {
    return reply.code(400).send({ error: "Invalid inquiry id" });
  }
});

// --- SHIPMENT QUOTES ---
fastify.post("/api/quotes", async (request, reply) => {
  try {
    const newQuote = new Quote(request.body);
    await newQuote.save();
    return reply.code(201).send({
      success: true,
      message: "Quote request received",
      quote: newQuote,
    });
  } catch (err) {
    return reply.code(400).send({ success: false, error: err.message });
  }
});

fastify.get("/api/quotes", async (request, reply) => {
  const { status } = request.query || {};
  const filter = status ? { status } : {};
  return await Quote.find(filter).sort({ createdAt: -1 });
});

fastify.patch("/api/quotes/:id", async (request, reply) => {
  try {
    const updated = await Quote.findByIdAndUpdate(
      request.params.id,
      request.body,
      { new: true, runValidators: true },
    );
    if (!updated) return reply.code(404).send({ error: "Quote not found" });
    return updated;
  } catch (err) {
    return reply.code(400).send({ error: err.message });
  }
});

fastify.delete("/api/quotes/:id", async (request, reply) => {
  await Quote.findByIdAndDelete(request.params.id);
  return { success: true };
});

// --- SHIPPING PARTNER APPLICATIONS ---
fastify.post("/api/partners", async (request, reply) => {
  try {
    const newPartner = new Partner(request.body);
    await newPartner.save();
    return reply.code(201).send({
      success: true,
      message: "Partner application received",
      partner: newPartner,
    });
  } catch (err) {
    return reply.code(400).send({ success: false, error: err.message });
  }
});

fastify.get("/api/partners", async (request, reply) => {
  const { status } = request.query || {};
  const filter = status ? { status } : {};
  return await Partner.find(filter).sort({ createdAt: -1 });
});

fastify.patch("/api/partners/:id", async (request, reply) => {
  try {
    const updated = await Partner.findByIdAndUpdate(
      request.params.id,
      request.body,
      { new: true, runValidators: true },
    );
    return updated;
  } catch (err) {
    return reply.code(400).send({ error: err.message });
  }
});

fastify.delete("/api/partners/:id", async (request, reply) => {
  await Partner.findByIdAndDelete(request.params.id);
  return { success: true };
});

// ============================================================
// --- RATE SHEET ---
// ============================================================

fastify.post("/api/rates/upload", async (request, reply) => {
  try {
    const data = await request.file();
    if (!data)
      return reply
        .code(400)
        .send({ success: false, error: "No file uploaded" });
    const isExcel =
      /\.(xlsx|xls)$/i.test(data.filename || "") ||
      /spreadsheetml|ms-excel/i.test(data.mimetype || "");
    if (!isExcel)
      return reply.code(400).send({
        success: false,
        error: "Only .xlsx / .xls files are accepted",
      });

    const buffer = await data.toBuffer();
    const parsed = parseRateSheet(buffer);

    await RateSheet.deleteMany({});
    const created = await RateSheet.create({
      title: parsed.title,
      companyName: parsed.companyName,
      address: parsed.address || "",
      transitTime: parsed.transitTime || "",
      zones: parsed.zones,
      rates: parsed.rates,
      isActive: true,
    });

    return reply.code(201).send({
      success: true,
      message: "Rate sheet replaced successfully",
      summary: {
        zones: parsed.zones.length,
        rates: parsed.rates.length,
        rateSheetId: created._id.toString(),
      },
    });
  } catch (err) {
    return reply
      .code(400)
      .send({ success: false, error: err.message || "Upload failed" });
  }
});

fastify.get("/api/rates", async (request, reply) => {
  try {
    const doc = await RateSheet.findOne({ isActive: true }).sort({
      uploadedAt: -1,
    });
    if (!doc)
      return reply
        .code(404)
        .send({ success: false, error: "No active rate sheet found" });
    return reply.send({ success: true, rateSheet: doc });
  } catch (err) {
    return reply.code(500).send({ success: false, error: err.message });
  }
});

const ZONE_A_STATES = [
  "PB",
  "HR",
  "RJ",
  "GJ",
  "BOM",
  "UP",
  "DL",
  "PUNJAB",
  "HARYANA",
  "RAJASTHAN",
  "GUJARAT",
  "MAHARASHTRA",
  "UTTAR PRADESH",
  "DELHI",
];

fastify.post("/api/rates/calculate", async (request, reply) => {
  try {
    const { weight, state } = request.body;
    if (!weight || weight <= 0)
      return reply
        .code(400)
        .send({ success: false, error: "Valid weight is required" });

    const normalizedState = (state || "").toUpperCase().trim();
    const isZoneA =
      ZONE_A_STATES.includes(normalizedState) ||
      ZONE_A_STATES.some((s) => normalizedState.includes(s));
    const targetZone = isZoneA ? "ZONE A" : "ZONE B";

    const rateSheet = await RateSheet.findOne({ isActive: true });
    if (!rateSheet)
      return reply
        .code(404)
        .send({ success: false, error: "No rate sheet available." });

    const ratesForZone = rateSheet.rates.filter(
      (r) => r.zoneName === targetZone,
    );
    ratesForZone.sort((a, b) => a.weightFrom - b.weightFrom);

    const matchedRate = ratesForZone.find((r) => {
      if (r.weightTo === null || r.weightTo === undefined)
        return weight >= r.weightFrom;
      return weight >= r.weightFrom && weight <= r.weightTo;
    });

    if (!matchedRate)
      return reply
        .code(400)
        .send({ success: false, error: "No rate found for this weight." });

    return reply.send({
      success: true,
      data: {
        weight,
        state: normalizedState,
        zone: targetZone,
        slabLabel: matchedRate.slabLabel,
        pricePerKg: matchedRate.pricePerKg,
        totalPrice: weight * matchedRate.pricePerKg,
        currency: "CAD",
        transitTime: rateSheet.transitTime || "10 – 12 Business Days",
      },
    });
  } catch (err) {
    return reply.code(500).send({ success: false, error: err.message });
  }
});

fastify.delete("/api/rates", async (request, reply) => {
  try {
    const res = await RateSheet.deleteMany({});
    return reply.send({ success: true, deleted: res.deletedCount });
  } catch (err) {
    return reply.code(500).send({ success: false, error: err.message });
  }
});

// ============================================================
// --- BOOKINGS (NEW) ---
// ============================================================

fastify.post("/api/bookings", async (request, reply) => {
  try {
    const { shipper, receiver, boxes, rateDetails, totalAmount } = request.body;
    const awbNo = "DCW" + Math.floor(10000000 + Math.random() * 90000000);

    const newBooking = new Booking({
      awbNo,
      shipper,
      receiver,
      boxes,
      rateDetails,
      totalAmount,
      status: "PENDING",
    });

    await newBooking.save();
    return reply.code(201).send({ success: true, booking: newBooking });
  } catch (err) {
    fastify.log.error(err);
    return reply.code(500).send({ success: false, error: err.message });
  }
});

fastify.get("/api/bookings", async (request, reply) => {
  try {
    const bookings = await Booking.find().sort({ createdAt: -1 });
    return reply.send({ success: true, bookings });
  } catch (err) {
    return reply.code(500).send({ success: false, error: err.message });
  }
});

fastify.patch("/api/bookings/:id", async (request, reply) => {
  try {
    const updated = await Booking.findByIdAndUpdate(
      request.params.id,
      request.body,
      { new: true, runValidators: true },
    );
    return updated || reply.code(404).send({ error: "Booking not found" });
  } catch (err) {
    return reply.code(400).send({ error: err.message });
  }
});

fastify.delete("/api/bookings/:id", async (request, reply) => {
  await Booking.findByIdAndDelete(request.params.id);
  return { success: true };
});
// ============================================================
// --- ADMIN CREDENTIALS ---
// ============================================================

// Simple SHA-256 hash (swap for bcrypt if you prefer stronger hashing)
const hashPassword = (pw) =>
  crypto.createHash("sha256").update(String(pw)).digest("hex");

// GET current admin (username only — never expose the hash)
fastify.get("/api/admin/credentials", async (request, reply) => {
  try {
    const admin = await Admin.findOne().sort({ createdAt: 1 });
    if (!admin) {
      return reply.send({
        success: true,
        username: "admin",
        initialized: false,
      });
    }
    return reply.send({
      success: true,
      username: admin.username,
      initialized: true,
      updatedAt: admin.updatedAt,
    });
  } catch (err) {
    return reply.code(500).send({ success: false, error: err.message });
  }
});

// PUT update credentials
fastify.put("/api/admin/credentials", async (request, reply) => {
  try {
    const { currentPassword, newUsername, newPassword } = request.body || {};

    if (!currentPassword) {
      return reply
        .code(400)
        .send({ success: false, error: "Current password is required." });
    }
    if (!newUsername && !newPassword) {
      return reply.code(400).send({
        success: false,
        error: "Provide a new username or new password.",
      });
    }
    if (newPassword && String(newPassword).length < 6) {
      return reply
        .code(400)
        .send({
          success: false,
          error: "Password must be at least 6 characters.",
        });
    }

    let admin = await Admin.findOne().sort({ createdAt: 1 });

    // First-time bootstrap: if no admin exists, accept "admin"/"admin123" as
    // the default current password and create the record.
    if (!admin) {
      const bootstrapOk =
        currentPassword === "admin123" ||
        currentPassword === process.env.ADMIN_PASSWORD;
      if (!bootstrapOk) {
        return reply
          .code(401)
          .send({ success: false, error: "Invalid current password." });
      }
      admin = new Admin({
        username: newUsername || process.env.ADMIN_USERNAME || "admin",
        passwordHash: hashPassword(newPassword || "admin123"),
      });
      await admin.save();
      return reply.send({
        success: true,
        message: "Admin credentials created.",
        username: admin.username,
      });
    }

    // Verify current password
    if (hashPassword(currentPassword) !== admin.passwordHash) {
      return reply
        .code(401)
        .send({ success: false, error: "Current password is incorrect." });
    }

    if (newUsername) admin.username = String(newUsername).trim();
    if (newPassword) admin.passwordHash = hashPassword(newPassword);

    await admin.save();

    return reply.send({
      success: true,
      message: "Credentials updated successfully.",
      username: admin.username,
    });
  } catch (err) {
    return reply.code(500).send({ success: false, error: err.message });
  }
});

// POST verify credentials (used by login page if you wire it later)
fastify.post("/api/admin/verify", async (request, reply) => {
  try {
    const { username, password } = request.body || {};
    if (!username || !password) {
      return reply
        .code(400)
        .send({ success: false, error: "Username and password required." });
    }

    let admin = await Admin.findOne().sort({ createdAt: 1 });

    // Bootstrap fallback: no admin yet → allow env/default credentials
    if (!admin) {
      const defaultUser = process.env.ADMIN_USERNAME || "admin";
      const defaultPass = process.env.ADMIN_PASSWORD || "admin123";
      if (username === defaultUser && password === defaultPass) {
        return reply.send({ success: true, username });
      }
      return reply
        .code(401)
        .send({ success: false, error: "Invalid credentials." });
    }

    if (admin.username !== username) {
      return reply
        .code(401)
        .send({ success: false, error: "Invalid credentials." });
    }
    if (hashPassword(password) !== admin.passwordHash) {
      return reply
        .code(401)
        .send({ success: false, error: "Invalid credentials." });
    }

    return reply.send({ success: true, username: admin.username });
  } catch (err) {
    return reply.code(500).send({ success: false, error: err.message });
  }
});

// ============================================================
// --- BLOGS & ARTICLES ---
// ============================================================

const getBlogsHandler = async (request, reply) => {
  try {
    const { category } = request.query || {};
    const filter = category && category !== "all" ? { category } : {};
    const blogs = await Blog.find(filter).sort({ createdAt: -1 });
    return reply.send({ success: true, data: blogs });
  } catch (err) {
    return reply.code(500).send({ success: false, message: err.message });
  }
};

const getBlogBySlugHandler = async (request, reply) => {
  try {
    const blog = await Blog.findOne({ slug: request.params.slug });
    if (!blog) {
      return reply
        .code(404)
        .send({ success: false, message: "Blog not found" });
    }
    return reply.send({ success: true, data: blog });
  } catch (err) {
    return reply.code(500).send({ success: false, message: err.message });
  }
};

const getAdminBlogsHandler = async (request, reply) => {
  try {
    const blogs = await Blog.find({}).sort({ createdAt: -1 });
    return reply.send({ success: true, data: blogs });
  } catch (err) {
    return reply.code(500).send({ success: false, message: err.message });
  }
};

const getAdminBlogByIdHandler = async (request, reply) => {
  try {
    const blog = await Blog.findById(request.params.id);
    if (!blog) {
      return reply
        .code(404)
        .send({ success: false, message: "Blog not found" });
    }
    return reply.send({ success: true, data: blog });
  } catch (err) {
    return reply.code(500).send({ success: false, message: err.message });
  }
};

const createBlogHandler = async (request, reply) => {
  try {
    const blogData = request.body || {};
    if (!blogData.slug && blogData.title) {
      blogData.slug = blogData.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "");
    }
    const blog = new Blog(blogData);
    await blog.save();
    return reply
      .code(201)
      .send({
        success: true,
        data: blog,
        message: "Blog created successfully",
      });
  } catch (err) {
    return reply.code(500).send({ success: false, message: err.message });
  }
};

const updateBlogHandler = async (request, reply) => {
  try {
    const blogData = request.body || {};
    if (!blogData.slug && blogData.title) {
      blogData.slug = blogData.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "");
    }
    const blog = await Blog.findByIdAndUpdate(
      request.params.id,
      { ...blogData, updatedAt: new Date() },
      { new: true, runValidators: true },
    );
    if (!blog) {
      return reply
        .code(404)
        .send({ success: false, message: "Blog not found" });
    }
    return reply.send({
      success: true,
      data: blog,
      message: "Blog updated successfully",
    });
  } catch (err) {
    return reply.code(500).send({ success: false, message: err.message });
  }
};

const deleteBlogHandler = async (request, reply) => {
  try {
    const blog = await Blog.findByIdAndDelete(request.params.id);
    if (!blog) {
      return reply
        .code(404)
        .send({ success: false, message: "Blog not found" });
    }
    return reply.send({ success: true, message: "Blog deleted successfully" });
  } catch (err) {
    return reply.code(500).send({ success: false, message: err.message });
  }
};

const uploadImageHandler = async (request, reply) => {
  try {
    const data = await request.file();
    if (!data) {
      return reply
        .code(400)
        .send({ success: false, message: "No file uploaded" });
    }

    const chunks = [];
    for await (const chunk of data.file) {
      chunks.push(chunk);
    }
    const buffer = Buffer.concat(chunks);

    // Try Cloudinary first if configured
    if (process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY) {
      try {
        const cloudinaryResult = await new Promise((resolve, reject) => {
          cloudinary.uploader
            .upload_stream(
              {
                folder: "dcw-blog-images",
                resource_type: "image",
                access_mode: "public",
                invalidate: true,
              },
              (error, result) => {
                if (error) reject(error);
                else resolve(result);
              },
            )
            .end(buffer);
        });

        if (cloudinaryResult && cloudinaryResult.secure_url) {
          return reply.send({
            success: true,
            url: cloudinaryResult.secure_url,
            message: "Image uploaded successfully",
          });
        }
      } catch (cloudErr) {
        fastify.log.warn(
          "Cloudinary upload failed, falling back to local storage: " +
            cloudErr.message,
        );
      }
    }

    // Local file fallback
    const ext = path.extname(data.filename) || ".jpg";
    const filename = `blog_${Date.now()}_${Math.floor(Math.random() * 100000)}${ext}`;
    const filePath = path.join(uploadDir, filename);
    await fs.promises.writeFile(filePath, buffer);

    const protocol = request.protocol || "http";
    const host =
      request.headers.host || `localhost:${process.env.PORT || 5000}`;
    const fileUrl = `${protocol}://${host}/uploads/${filename}`;

    return reply.send({
      success: true,
      url: fileUrl,
      message: "Image uploaded successfully",
    });
  } catch (err) {
    fastify.log.error(err);
    return reply.code(500).send({ success: false, message: err.message });
  }
};

// Public Blog Routes
fastify.get("/api/blogs", getBlogsHandler);
fastify.get("/blogs", getBlogsHandler);
fastify.get("/api/blogs/:slug", getBlogBySlugHandler);
fastify.get("/blogs/:slug", getBlogBySlugHandler);

// Admin Blog CRUD Routes (Both /admin/... and /api/admin/... for total compatibility)
fastify.get("/api/admin/blogs", getAdminBlogsHandler);
fastify.get("/admin/blogs", getAdminBlogsHandler);
fastify.get("/api/admin/blogs/:id", getAdminBlogByIdHandler);
fastify.get("/admin/blogs/:id", getAdminBlogByIdHandler);
fastify.post("/api/admin/blogs", createBlogHandler);
fastify.post("/admin/blogs", createBlogHandler);
fastify.put("/api/admin/blogs/:id", updateBlogHandler);
fastify.put("/admin/blogs/:id", updateBlogHandler);
fastify.delete("/api/admin/blogs/:id", deleteBlogHandler);
fastify.delete("/admin/blogs/:id", deleteBlogHandler);

// Admin Image Upload
fastify.post("/api/admin/upload-image", uploadImageHandler);
fastify.post("/admin/upload-image", uploadImageHandler);

// --- START SERVER ---
const start = async () => {
  try {
    if (!process.env.MONGO_URI)
      throw new Error("MONGO_URI is not set in the .env file");
    await mongoose.connect(process.env.MONGO_URI);
    fastify.log.info("MongoDB Connected");

    // Seed initial blogs if collection is empty
    await seedBlogsIfEmpty();

    await fastify.listen({ port: process.env.PORT || 5000, host: "0.0.0.0" });
    console.log(`Server running on port ${process.env.PORT || 5000}`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};
start();
