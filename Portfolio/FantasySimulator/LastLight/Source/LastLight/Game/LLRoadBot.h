#pragma once
#include "CoreMinimal.h"
#include "Game/LLBot.h"
#include "LLRoadBot.generated.h"

/** 등길을 끝까지 플레이하는 검증용 봇. 화면에 뜨는 안내와 사람의 조작만 쓴다.
 *  정책 "빈것:거미" 빈것 burn | call | leave | fall, 거미 chase | split | bell | both */
UCLASS()
class LASTLIGHT_API ALLRoadBot : public ALLBot
{
	GENERATED_BODY()
public:
	virtual void Tick(float Dt) override;
protected:
	virtual FString Prefix() const override;
private:
	bool Follow(float ToX);      // 길을 따라 걷는다. 닿으면 참
	void Press_(float Wait);
	void RaidTick(float Dt);
	FString Fate() const;
	FString Hunt() const;
	bool bOrdered = false, bHold = false, bBoundSeen = false;
	float LookAround = 0, BoundLook = 0;
	bool bTurn = false;
};
