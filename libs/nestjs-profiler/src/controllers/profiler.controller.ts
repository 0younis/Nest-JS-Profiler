import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  Res,
  Inject,
  Optional,
  NotFoundException,
  HttpStatus,
  UnauthorizedException,
  InternalServerErrorException,
  DefaultValuePipe,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';

import type { Response, Request } from 'express';

import {
  createHmac,
} from 'crypto';

import * as fs from 'fs';
import * as path from 'path';

import { ProfilerService } from '../services/profiler.service';
import { ViewService } from '../services/view.service';
import { TemplateBuilderService } from '../services/template-builder.service';
import { EntityExplorerService } from '../services/entity-explorer.service';
import { RouteExplorerService } from '../services/route-explorer.service';
import { HealthService } from '../services/health.service';
import { CodeQualityService } from '../services/code-quality.service';
import { CronExplorerService } from '../services/cron-explorer.service';
import { MemoryService } from '../services/memory.service';
import { ErdService } from '../services/erd.service';

import type { ProfilerOptions } from '../common/profiler-options.interface';
import { ProfilerAuthGuard } from '../guards/profiler.guard';

@UseGuards(ProfilerAuthGuard)
@Controller('__profiler')
export class ProfilerController {
  constructor(
    private readonly profilerService: ProfilerService,
    private readonly viewService: ViewService,
    private readonly templateBuilder: TemplateBuilderService,
    private readonly entityExplorer: EntityExplorerService,
    private readonly routeExplorer: RouteExplorerService,

    @Optional()
    private readonly healthService?: HealthService,

    @Optional()
    private readonly codeQualityService?: CodeQualityService,

    @Optional()
    private readonly cronExplorer?: CronExplorerService,

    @Optional()
    private readonly memoryService?: MemoryService,

    @Optional()
    private readonly erdService?: ErdService,

    @Optional()
    @Inject('PROFILER_OPTIONS')
    private readonly profilerOptions?: ProfilerOptions,
  ) {}

  private get authEnabled(): boolean {
    return true;
  }

  // ============================================================
  // RESPONSE HELPERS
  // ============================================================

  private renderLayout(
    title: string,
    content: string,
    activeTab?: string,
  ): string {
    return this.viewService.renderWithLayout(
      title,
      content,
      activeTab,
      this.authEnabled,
    );
  }

  private setHtml(res: Response, html: string): void {
    res.header('Content-Type', 'text/html');
    res.send(html);
  }

  private createToken(username: string): {
    token: string;
    expiresAt: number;
  } {
    const auth = this.profilerOptions?.auth;

    if (!auth?.password) {
      throw new InternalServerErrorException(
        'Profiler authentication is not configured.',
      );
    }

    const expiresAt = Date.now() + 86400000;

    const payload = Buffer.from(
      JSON.stringify({ username, expiresAt }),
    ).toString('base64url');

    const signature = createHmac(
      'sha256',
      auth.password,
    )
      .update(payload)
      .digest('hex');

    return {
      token: `${payload}.${signature}`,
      expiresAt,
    };
  }

  private setAuthCookie(res: Response, token: string): void {
    const secure =
      process.env.NODE_ENV === 'production'
        ? '; Secure'
        : '';

    res.header(
      'Set-Cookie',
      `__profiler_auth=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/__profiler; Max-Age=86400${secure}`,
    );
  }

  private clearAuthCookie(res: Response): void {
    res.header(
      'Set-Cookie',
      '__profiler_auth=; HttpOnly; SameSite=Strict; Path=/__profiler; Max-Age=0',
    );
  }

  private resolveSafeFile(
    baseDirectory: string,
    filename: string,
  ): string | null {
    const base = path.resolve(baseDirectory);
    const candidate = path.resolve(base, filename);

    if (!candidate.startsWith(base + path.sep)) {
      return null;
    }

    return candidate;
  }

  // ============================================================
  // DASHBOARD
  // ============================================================

  @Get()
  async dashboard(@Res() res: Response) {
    return this.summary(res);
  }

  @Get('view/summary')
  async summary(@Res() res: Response) {
    const stats = await this.profilerService.getSummaryStats();

    const content =
      this.templateBuilder.buildSummaryPage(stats);

    this.setHtml(
      res,
      this.renderLayout('Summary', content, 'summary'),
    );
  }

  @Get('view/requests')
  async requestsList(@Res() res: Response) {
    const profiles =
      await this.profilerService.getDashboardData();

    const content =
      this.templateBuilder.buildDashboard(profiles);

    this.setHtml(
      res,
      this.renderLayout('Requests', content, 'requests'),
    );
  }

  // ============================================================
  // JSON
  // ============================================================

  @Get('json')
  async listJson() {
    return this.profilerService.getAllProfilesJson();
  }

  @Get(':id/json')
  async detailJson(@Param('id') id: string) {
    const profile =
      await this.profilerService.getProfileJson(id);

    if (!profile) {
      throw new NotFoundException('Profile not found');
    }

    return profile;
  }

  // ============================================================
  // AUTHENTICATION
  // ============================================================

  @Get('login')
  async loginPage(
    @Res() res: Response,
    @Query('returnTo') returnTo?: string,
  ) {
    const safeReturnTo =
      returnTo?.startsWith('/__profiler') &&
      !returnTo.startsWith('//')
        ? returnTo
        : '/__profiler';

    const html = this.viewService.render('login', {
      returnTo: safeReturnTo,
    });

    this.setHtml(res, html);
  }

  @Post('api/login')
  async apiLogin(
    @Res() res: Response,
    @Body()
    body: {
      username?: string;
      password?: string;
    },
  ) {
    const auth = this.profilerOptions?.auth;

    if (!auth?.username || !auth?.password) {
      throw new InternalServerErrorException(
        'Profiler authentication is not configured.',
      );
    }

    const username = body?.username || '';
    const password = body?.password || '';

    if (
      username !== auth.username ||
      password !== auth.password
    ) {
      throw new UnauthorizedException(
        'Invalid username or password.',
      );
    }

    const result = this.createToken(username);

    this.setAuthCookie(res, result.token);

    return res.json({
      ...result,
      username,
    });
  }

  @Get('logout')
  async logout(@Res() res: Response) {
    this.clearAuthCookie(res);

    const html = `<!DOCTYPE html>
<html>
<head>
<title>Signing out...</title>
<script>
try {
  localStorage.removeItem('__profiler_auth');
} catch(e) {}

window.location.replace(
  location.pathname.replace('/logout', '/login')
);
</script>
</head>
<body></body>
</html>`;

    this.setHtml(res, html);
  }

  // ============================================================
  // PROFILE DETAILS
  // ============================================================

  @Get(':id')
  async detail(
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const profile =
      await this.profilerService.getProfileDetail(id);

    if (!profile) {
      const content =
        this.templateBuilder.buildNotFound(id);

      res.status(HttpStatus.NOT_FOUND);

      this.setHtml(
        res,
        this.renderLayout('Profile Not Found', content),
      );

      return;
    }

    const content =
      this.templateBuilder.buildDetail(profile);

    this.setHtml(
      res,
      this.renderLayout(`Request ${profile.id}`, content),
    );
  }

  // ============================================================
  // DATABASE QUERIES
  // ============================================================

  @Get('view/queries')
  async listQueries(@Res() res: Response) {
    const queries =
      await this.profilerService.getQueriesList();

    const content =
      this.templateBuilder.buildQueriesList(queries);

    this.setHtml(
      res,
      this.renderLayout(
        'Database Queries',
        content,
        'queries',
      ),
    );
  }

  @Get('debug/test-query')
  async debugQuery() {
    const { Client } = require('pg');

    const client = new Client({
      host: process.env.DB_HOST || 'localhost',
      port: Number(process.env.DB_PORT || 5432),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      connectionTimeoutMillis: 5000,
    });

    try {
      await client.connect();
      await client.query('SELECT 1 AS test_query');

      return {
        status: 'success',
        message: 'Database query executed successfully.',
      };
    } catch {
      return {
        status: 'error',
        message: 'Database connection or query failed.',
      };
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  // ============================================================
  // LOGS
  // ============================================================

  @Get('view/logs')
  async listLogs(
    @Res() res: Response,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe)
    page: number,
  ) {
    if (page < 1) {
      res.status(400).send('Invalid page number');
      return;
    }

    const {
      logs,
      currentPage,
      totalPages,
      totalLogs,
    } = await this.profilerService.getLogsList(page);

    const content =
      this.templateBuilder.buildLogsList(
        logs,
        currentPage,
        totalPages,
        totalLogs,
      );

    this.setHtml(
      res,
      this.renderLayout(
        'Application Logs',
        content,
        'logs',
      ),
    );
  }

  @Get('view/logs/live')
  async liveLogsPage(@Res() res: Response) {
    const content =
      this.templateBuilder.buildLiveLogsPage();

    this.setHtml(
      res,
      this.renderLayout(
        'Live Logs',
        content,
        'live-logs',
      ),
    );
  }

  @Get('logs/stream')
  liveLogsStream(@Res() res: Response) {
    res.header('Content-Type', 'text/event-stream');
    res.header('Cache-Control', 'no-cache');
    res.header('Connection', 'keep-alive');
    res.header('X-Accel-Buffering', 'no');

    res.flushHeaders();

    let closed = false;
    const batch: unknown[] = [];

    let batchTimer: ReturnType<typeof setTimeout> | null = null;

    const flush = () => {
      batchTimer = null;

      if (
        closed ||
        res.destroyed ||
        res.writableEnded ||
        batch.length === 0
      ) {
        return;
      }

      const payload = batch.splice(0);

      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const onLog = (log: unknown) => {
      if (closed || res.destroyed) return;

      batch.push(log);

      if (!batchTimer) {
        batchTimer = setTimeout(flush, 50);
      }
    };

    const heartbeat = setInterval(() => {
      if (!closed && !res.destroyed && !res.writableEnded) {
        res.write(': heartbeat\n\n');
      }
    }, 15000);

    const cleanup = () => {
      if (closed) return;

      closed = true;

      if (batchTimer) {
        clearTimeout(batchTimer);
        batchTimer = null;
      }

      clearInterval(heartbeat);

      this.profilerService.logEmitter.off('log', onLog);

      batch.length = 0;
    };

    this.profilerService.logEmitter.on('log', onLog);

    res.write(
      `data: ${JSON.stringify({
        level: 'system',
        message: 'Stream connected',
        timestamp: Date.now(),
      })}\n\n`,
    );

    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  // ============================================================
  // ENTITIES
  // ============================================================

  @Get('view/entities')
  async listEntities(@Res() res: Response) {
    const entities = this.entityExplorer.getEntities();

    const content =
      this.templateBuilder.buildEntitiesList(entities);

    this.setHtml(
      res,
      this.renderLayout(
        'Entity Explorer',
        content,
        'entities',
      ),
    );
  }

  // ============================================================
  // ROUTES
  // ============================================================

  @Get('view/routes')
  async listRoutes(@Res() res: Response) {
    const routes = this.routeExplorer.getRoutes();

    const content =
      this.templateBuilder.buildRoutesList(routes);

    this.setHtml(
      res,
      this.renderLayout(
        'Routes Explorer',
        content,
        'routes',
      ),
    );
  }

  // ============================================================
  // CACHE
  // ============================================================

  @Get('view/cache')
  async listCache(@Res() res: Response) {
    const cacheOps =
      await this.profilerService.getCacheList();

    const content =
      this.templateBuilder.buildCacheList(cacheOps);

    this.setHtml(
      res,
      this.renderLayout(
        'Cache Operations',
        content,
        'cache',
      ),
    );
  }

  // ============================================================
  // OUTBOUND HTTP
  // ============================================================

  @Get('view/http-calls')
  async listHttpCalls(@Res() res: Response) {
    const calls =
      await this.profilerService.getHttpCallsList();

    const content =
      this.templateBuilder.buildHttpCallsList(calls);

    this.setHtml(
      res,
      this.renderLayout(
        'Outbound HTTP',
        content,
        'http-calls',
      ),
    );
  }

  // ============================================================
  // HEALTH
  // ============================================================

  @Get('view/health')
  async healthPage(@Res() res: Response) {
    const content =
      this.templateBuilder.buildHealthPage();

    this.setHtml(
      res,
      this.renderLayout('Health', content, 'health'),
    );
  }

  @Get('api/health')
  async healthAudit(@Query('force') force?: string) {
    return this.healthService?.runHealthCheck(force === 'true');
  }

  // ============================================================
  // CODE QUALITY
  // ============================================================

  @Get('view/code-quality')
  async codeQualityPage(@Res() res: Response) {
    const content =
      this.templateBuilder.buildCodeQualityPage();

    this.setHtml(
      res,
      this.renderLayout(
        'Code Quality',
        content,
        'code-quality',
      ),
    );
  }

  @Get('api/code-quality')
  async codeQualityAudit(@Query('force') force?: string) {
    return this.codeQualityService?.runCheck(force === 'true');
  }

  // ============================================================
  // EVENTS
  // ============================================================

  @Get('view/events')
  async eventsPage(@Res() res: Response) {
    const content =
      this.templateBuilder.buildEventsPage();

    this.setHtml(
      res,
      this.renderLayout(
        'Event Tracking',
        content,
        'events',
      ),
    );
  }

  @Get('api/events')
  async eventsApi() {
    return this.profilerService.getEventsList();
  }

  // ============================================================
  // CRON JOBS
  // ============================================================

  @Get('view/cron-jobs')
  async cronJobsPage(@Res() res: Response) {
    const report = this.cronExplorer?.getReport() ?? [];

    const cronDataJson = JSON.stringify(report).replace(
      /</g,
      '\\u003c',
    );

    const content = this.viewService.render('cron-jobs', {
      cronDataJson,
    });

    this.setHtml(
      res,
      this.renderLayout(
        'Scheduled Jobs',
        content,
        'cron-jobs',
      ),
    );
  }

  @Get('api/cron-jobs')
  async cronJobsApi() {
    return this.cronExplorer?.getReport() ?? [];
  }

  // ============================================================
  // MEMORY
  // ============================================================

  @Get('view/memory')
  async memoryPage(@Res() res: Response) {
    const report = this.memoryService?.getReport() ?? {};

    const reportJson = JSON.stringify(report).replace(
      /</g,
      '\\u003c',
    );

    const content = this.viewService.render('memory', {
      reportJson,
    });

    this.setHtml(
      res,
      this.renderLayout('Memory', content, 'memory'),
    );
  }

  @Get('api/memory')
  async memoryApi() {
    return this.memoryService?.getReport() ?? {};
  }

  @Post('api/memory/gc')
  async memoryGc() {
    if (!this.memoryService) {
      throw new InternalServerErrorException(
        'Memory service is unavailable.',
      );
    }

    return this.memoryService.forceGc();
  }

  @Post('api/memory/snapshot')
  async memorySnapshot(@Res() res: Response) {
    if (!this.memoryService) {
      throw new InternalServerErrorException(
        'Memory service is unavailable.',
      );
    }

    const result = this.memoryService.takeSnapshot();

    if (!result.success || !result.filePath) {
      return res.status(500).json({
        success: false,
        message: result.message,
      });
    }

    const filePath = path.resolve(result.filePath);
    const fileName = path.basename(filePath);

    res.header('Content-Type', 'application/octet-stream');

    res.header(
      'Content-Disposition',
      `attachment; filename="${fileName.replace(/["\r\n]/g, '_')}"`,
    );

    const stream = fs.createReadStream(filePath);

    let cleaned = false;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      fs.unlink(filePath, () => undefined);
    };

    stream.on('error', (error) => {
      if (!res.headersSent) {
        res.status(500).json({
          success: false,
          message: 'Failed to stream snapshot.',
        });
      } else {
        res.destroy(error);
      }

      cleanup();
    });

    res.on('finish', cleanup);

    res.on('close', () => {
      if (!res.writableFinished) {
        stream.destroy();
        cleanup();
      }
    });

    stream.pipe(res);
  }

  // ============================================================
  // ERD
  // ============================================================

  @Get('view/erd')
  erdPage(@Res() res: Response) {
    const content = this.viewService.render('erd', {
      schemasJson: '[]',
    });

    this.setHtml(
      res,
      this.renderLayout('ERD', content, 'erd'),
    );
  }

  @Get('api/erd')
  async erdApi() {
    return this.erdService?.getSchemas() ?? [];
  }

  // ============================================================
  // EXCEPTIONS
  // ============================================================

  @Get('view/exceptions')
  async exceptionsPage(@Res() res: Response) {
    const content =
      this.templateBuilder.buildExceptionsPage();

    this.setHtml(
      res,
      this.renderLayout(
        'Exceptions',
        content,
        'exceptions',
      ),
    );
  }

  @Get('api/exceptions')
  async exceptionsApi() {
    return this.profilerService.getExceptionsList();
  }

  // ============================================================
  // ASSETS
  // ============================================================

  @Get('assets/:file')
  async serveAsset(
    @Param('file') file: string,
    @Res() res: Response,
  ) {
    const assetsPath = path.resolve(
      __dirname,
      '..',
      'assets',
    );

    const filePath = this.resolveSafeFile(
      assetsPath,
      file,
    );

    const allowedExtensions = new Set([
      '.png',
      '.ico',
      '.svg',
      '.css',
      '.js',
      '.jpg',
      '.jpeg',
      '.webp',
      '.woff',
      '.woff2',
    ]);

    const ext = path.extname(file).toLowerCase();

    if (!filePath || !allowedExtensions.has(ext)) {
      return res.status(404).send('Asset not found');
    }

    if (!fs.existsSync(filePath)) {
      return res.status(404).send('Asset not found');
    }

    const contentTypes: Record<string, string> = {
      '.png': 'image/png',
      '.ico': 'image/x-icon',
      '.svg': 'image/svg+xml',
      '.css': 'text/css',
      '.js': 'text/javascript',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.woff': 'font/woff',
      '.woff2': 'font/woff2',
    };

    res.header('Content-Type', contentTypes[ext]);

    res.header(
      'Cache-Control',
      'public, max-age=86400',
    );

    const stream = fs.createReadStream(filePath);

    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).send('Failed to read asset');
      } else {
        res.destroy();
      }
    });

    stream.pipe(res);
  }

  // ============================================================
  // JAVASCRIPT
  // ============================================================

  @Get('js/:file')
  async serveJs(
    @Param('file') file: string,
    @Res() res: Response,
  ) {
    if (path.extname(file).toLowerCase() !== '.js') {
      return res.status(404).send('Script not found');
    }

    const jsPath = path.resolve(
      __dirname,
      '..',
      'views',
      'js',
    );

    const filePath = this.resolveSafeFile(
      jsPath,
      file,
    );

    if (!filePath || !fs.existsSync(filePath)) {
      return res.status(404).send('Script not found');
    }

    res.header('Content-Type', 'text/javascript');

    res.header(
      'Cache-Control',
      'public, max-age=86400',
    );

    const stream = fs.createReadStream(filePath);

    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).send('Failed to read script');
      } else {
        res.destroy();
      }
    });

    stream.pipe(res);
  }
}