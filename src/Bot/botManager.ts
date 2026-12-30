import { denyExternalExecution } from "../security/executionContainment.js";
import { BotModel } from "../models/BotModel.js";
import type { IBot } from "../models/BotModel.js";
import { convertBotDocToBotConfig } from "./botMapper.js";
import { startTradingBot } from "./tradingBot.js";
import pino from "pino";

const logger = pino();

/**
 * BotManager keeps in-memory registry of running bots, persists status,
 * and supports resumeAllOnStartup.
 */
class BotManager {
  private activeBots = new Map<string, { stop: () => Promise<void> }>();

  async startBot(botDoc: IBot) {
    denyExternalExecution();
    if (this.activeBots.has(botDoc.id)) {
      logger.info("botManager diagnostic");
      return;
    }

    console.log("botManager diagnostic");


    // persist DB status
    await BotModel.findByIdAndUpdate(botDoc.id, { status: "running" });

    // convert doc -> config expected by engine
    const config = convertBotDocToBotConfig(botDoc);

    const stopFn = await startTradingBot(config, botDoc);

    this.activeBots.set(botDoc.id, { stop: stopFn });

    console.log("botManager diagnostic");


    logger.info("Started bot");
  }

  async stopBot(botId: string) {
    console.log("botManager diagnostic");
    const entry = this.activeBots.get(botId);
    if (entry) {
      try {
        await entry.stop();
      } catch (e) {
        console.error("botManager operation failed");
        logger.error("botManager operation failed");
      }
      this.activeBots.delete(botId);
    }
    await BotModel.findByIdAndUpdate(botId, { status: "stopped" });
    console.log("botManager diagnostic");
    logger.info("Stopped bot");
  }

  async resumeAllOnStartup() {
    // Existing records remain untouched pending owner reconciliation.
    return;
  }

  getActiveBotIds() {
    return Array.from(this.activeBots.keys());
  }
}

export const botManager = new BotManager();
