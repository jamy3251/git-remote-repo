#pragma once
#include "CoreMinimal.h"
#include "Game/LLBot.h"
#include "LLRingBot.generated.h"

class ALLRingGame;

/**
 * 첫 고리 이레를 끝까지 플레이하는 검증용 봇. 사람과 같은 조작(걷기, E, F, R, 숫자)만 쓴다.
 * 정책 "길순서:빈것" 예 WENS:call. 길순서는 기둥을 세울 길의 차례(N E S W), 빈것은 call | burn | leave.
 */
UCLASS()
class LASTLIGHT_API ALLRingBot : public ALLBot
{
	GENERATED_BODY()
public:
	virtual void Tick(float Dt) override;
protected:
	virtual FString Prefix() const override;
private:
	ALLRingGame* G() const;
	bool Route(const FVector& P, float Reach, const FVector& Look = FVector::ZeroVector);   // 길을 따라 간다. 닿으면 참
	void Use_(float Wait);
	bool Talk(const FString& Who, const FVector& Stand);   // 다 들었으면 참
	bool TalkAll(const TArray<FString>& Who);
	void Morning(float Dt);
	void Day(float Dt);
	bool Build(int32 Road);                                  // 그 길에서 할 일이 있으면 참
	bool Play(int32 Road);                                   // 구역 놀이. 끝났으면 거짓
	void Dusk();
	void Night(float Dt);
	void Raid(float Dt);
	void Market(float Dt);
	int32 Pick() const;                                      // 오늘 세울 길
	FString Order() const;
	FString Hollow() const;
	TSet<FString> Heard;
	int32 SeenDay = 0, Signal = 0, LastPhase = -1;
	float PlayFor = 0, Wait = 0, Since = 0, Backoff = 0;
	bool bDuskSet = false, bHome = false, bOrdered = false, bAsked = false, bHanded = false;
	FString AskedFact[2];
	int32 Verdicts[2] = {0, 0};
};
